// The app: live state of the pool, the attack, and standing by as a buyer.
import { Keypair } from '@stellar/stellar-sdk';
import deployment from '../deployments/testnet.json';
import {
  BORROW, EXPLORER, SUPPLY_COLLATERAL, WalletError, ensureAccount, errorCode, isUnreachable, num, read, send,
  submitArgs, units,
} from '../lib/chain.mjs';
import { outlook } from '../lib/outlook.mjs';
import { createLoanPane, replay } from './loan.js';
import * as freighter from './wallet.js';

const { standby, market, bond, usdc, plainPool, guardedPool } = deployment.contracts;
const $ = (selector, root = document) => root.querySelector(selector);
const app = $('#app');
const C_FACTOR = 0.9;
const REFRESH_MS = 12_000;

const fmt = (n, digits = 0) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const price = (n) => `$${fmt(n, n < 10 ? 3 : 2)}`;
const minutes = (secs) => (secs >= 86400 ? `${fmt(secs / 86400)} days` : `${Math.max(1, Math.ceil(secs / 60))} min`);

/** Build an element; strings become text, never markup. */
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attributes)) {
    if (k === 'onclick') node.addEventListener('click', v);
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}
const txLink = (hash, text = 'See the transaction') =>
  el('a', { href: `${EXPLORER}/tx/${hash}`, target: '_blank', rel: 'noreferrer' }, text);

// ---- Who is acting: a throwaway wallet kept in this browser, or the visitor's own ----

const STORE = 'standby-testnet-wallet';
let throwaway;
let own = null; // Freighter, once connected
function testWallet() {
  const saved = localStorage.getItem(STORE);
  throwaway ??= saved ? Keypair.fromSecret(saved) : null;
  return throwaway;
}
const wallet = () => own ?? testWallet();
const me = () => wallet()?.publicKey();

async function fundedTestWallet() {
  if (!testWallet()) {
    const fresh = Keypair.random();
    await ensureAccount(fresh.publicKey());
    localStorage.setItem(STORE, fresh.secret());
    throwaway = fresh;
  }
  return throwaway;
}
async function funded() {
  if (!own) return fundedTestWallet();
  const who = own; // the visitor may switch accounts while we wait
  await ensureAccount(who.publicKey());
  return who;
}
/** Demo money for `who`. Anyone may mint it, so the test wallet does and Freighter has one thing to approve. */
const mint = async (who, token, amount) =>
  send(token, await fundedTestWallet(), 'mint', { to: who.publicKey(), amount });

// ---- Reading ----

let state;
let readings = 0;
async function refresh() {
  const reading = ++readings;
  const loanRead = loanPane.refresh();
  loanRead.catch(() => {}); // awaited below, after the rest
  const [terms, quote, book, m, pool, totals, owed] = await Promise.all([
    read(standby, 'terms'),
    read(standby, 'quote'),
    read(standby, 'commitments'),
    read(market, 'market'),
    read(guardedPool, 'get_config'),
    read(standby, 'totals'),
    me() ? read(standby, 'claimable', { maker: me() }) : null,
  ]);
  await loanRead;
  if (reading !== readings) return; // a later reading is on its way
  state = { terms, quote, book, m, pool, totals, owed, now: Date.now() / 1000 };
  draw();
}
const refreshQuietly = () => refresh().catch((error) => {
  console.error(error);
  if (!state) $('#wall-summary').textContent = 'Could not reach Stellar testnet. Trying again…';
});

/** Count a figure to its new value, so that a change is seen as one. */
const counts = new Map();
function count(node, to, format) {
  const last = counts.get(node);
  if (last?.to === to) return;
  cancelAnimationFrame(last?.frame);
  const from = last?.to ?? to;
  const entry = { to };
  counts.set(node, entry);
  if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    node.textContent = format(to);
    return;
  }
  const started = performance.now();
  const tick = (now) => {
    const t = Math.min(1, Math.max(0, now - started) / 700);
    node.textContent = format(from + (to - from) * (1 - (1 - t) ** 3));
    if (t < 1) entry.frame = requestAnimationFrame(tick);
  };
  entry.frame = requestAnimationFrame(tick);
}

function draw() {
  const { terms, quote, book, m, pool } = state;
  const marketPrice = num(quote.market_price ?? 0n);
  const poolPrice = num(quote.pool_price ?? 0n);
  const target = num(quote.units_to_cover);

  count($('#market-price'), marketPrice, price);
  count($('#pool-price'), poolPrice, price);
  count($('#cash'), num(quote.cash), (n) => `$${fmt(n)}`);
  count($('#plain [data-limit]'), 100 * marketPrice * C_FACTOR, (n) => `$${fmt(n)}`);
  count($('#guarded [data-limit]'), 100 * poolPrice * C_FACTOR, (n) => `$${fmt(n)}`);
  const summary = pool.status > 1
    ? 'Closed to new loans: a liquidation used some of the buyers’ cash. It opens again when they are replaced.'
    : `${fmt(num(quote.units_covered))} of the ${fmt(target)} bonds this pool may hold have a buyer, at ${price(num(quote.committed_price))} on average.`;
  if (!endReplay) $('#wall-summary').textContent = summary;
  dispatchEvent(new CustomEvent('standby', {
    detail: { market: marketPrice, promised: num(quote.committed_price), covered: num(quote.units_covered) / target },
  }));
  drawBuyers(book, target, Number(terms.notice_secs));

  const spiked = marketPrice > 20;
  $('#spike').textContent = spiked ? 'Bring the price back down' : 'Push the price up 100×';
  $('#spike-note').textContent = spiked
    ? `One bond now “costs” ${price(marketPrice)}. The pool that trusts the market believes it.`
    : `The market’s only maker has left, so a trade of about ${price(spikeCost())} is enough.`;

  const notice = Number(terms.notice_secs);
  $('#maker-terms').textContent =
    `Earn ${terms.fee_bps / 100}% a year on the cash you lock. Leaving takes ${minutes(notice)} of notice here; ` +
    'a real pool would ask for a week.';
  drawOutlook();
  drawMine(notice);
  loanPane.draw();
}

/** One row per promise, best price first. Each bar starts where the one above it ends. */
const rows = new Map();
function drawBuyers(book, target, notice) {
  const seen = new Set();
  let at = 0;
  const place = (id, kind, title, who, size) => {
    let row = rows.get(id);
    if (!row) {
      row = el('tr', {},
        el('td', {}, el('b'), el('span')), el('td', {}, el('div', { class: 'cover' }, el('i'))), el('td'));
      rows.set(id, row);
    }
    seen.add(id);
    row.className = kind;
    $('b', row).textContent = title;
    $('span', row).textContent = who;
    $('i', row).style.left = `${(at / target) * 100}%`;
    $('i', row).style.width = `${(size / target) * 100}%`;
    row.lastChild.textContent = fmt(size);
    // Only touch the order when it changed, so that nothing restarts.
    const here = $('#buyers').children[seen.size - 1];
    if (here !== row) $('#buyers').insertBefore(row, here ?? null);
    at += size;
  };
  for (const c of book) {
    const size = Math.max(0, Math.min(num(c.units), target - at));
    const mine = c.maker === me();
    const leaving = c.notice_at > 0n;
    const left = Number(c.notice_at) + notice - state.now;
    const who = mine ? 'You' : `${c.maker.slice(0, 4)}…${c.maker.slice(-4)}`;
    place(c.id, `${mine ? 'mine' : ''} ${leaving ? 'leaving' : ''}`, price(num(c.price)),
      !leaving ? who : left > 0 ? `${who}, leaving in ${minutes(left)}` : `${who}, free to leave`, size);
  }
  if (target - at > 0.5) place('gap', 'gap', 'No buyer', 'counts as $0', target - at);
  for (const [id, row] of rows) {
    if (!seen.has(id)) {
      row.remove();
      rows.delete(id);
    }
  }
}

function drawMine(notice) {
  const promises = state.book.filter((c) => c.maker === me()).map((c) => {
    const left = c.notice_at > 0n ? Number(c.notice_at) + notice - state.now : null;
    const [status, label, method, done] =
      left === null ? ['Standing by', 'Give notice', 'give_notice', 'Notice given. You stay bound until it runs out.']
        : left > 0 ? [`Leaving, free in ${minutes(left)}`, 'Stay after all', 'cancel_notice', 'You are standing by again.']
          : ['Free to leave', 'Take cash back', 'withdraw', 'Your cash is back in your wallet.'];
    return el('div', { class: 'promise' },
      el('p', {}, el('b', {}, `${fmt(num(c.units))} bonds at ${price(num(c.price))}`), el('span', {}, status)),
      el('button', { class: 'button plain', onclick: (e) => maker(e, method, { id: c.id }, done) }, label));
  });
  const { owed } = state;
  if (owed && (owed.quote > 0n || owed.asset > 0n)) {
    const things = [
      owed.quote > 0n && `$${num(owed.quote).toLocaleString('en-US', { maximumFractionDigits: 7 })} in fees`,
      owed.asset > 0n && `${fmt(num(owed.asset), 2)} bonds`,
    ].filter(Boolean);
    promises.push(el('div', { class: 'promise' },
      el('p', {}, el('b', {}, things.join(' and ')), el('span', {}, 'Yours to collect')),
      el('button', { class: 'button plain', onclick: (e) => maker(e, 'claim', { maker: me() }, 'Collected.') }, 'Collect')));
  }
  $('#mine').replaceChildren(...promises);
}

// ---- Acting ----

function show(node, kind, ...content) {
  node.className = `outcome ${kind}`;
  node.replaceChildren(...content);
}

const REASONS = {
  3: 'That price is below the lowest this pool accepts.',
  4: 'That is too small: each promise must cover at least 6,250 bonds.',
  5: 'Every slot is taken. Try again when a buyer leaves.',
  9: 'Your notice has not run out yet.',
  16: 'The buyers do not have enough cash left for this loan.',
  1206: 'The pool is closed until the buyers used in a liquidation are replaced.',
};

function explain(error) {
  if (error instanceof WalletError) return error.message;
  if (isUnreachable(error)) {
    return 'The connection to testnet dropped, even after trying again. It may still have gone through: check the figures here first.';
  }
  return REASONS[errorCode(error)] ?? 'Testnet did not accept that. Try again in a moment.';
}

/** Run an action from a button: one at a time, with the outcome written next to it. */
let busy = false;
async function act(button, outcome, work) {
  if (busy) return;
  busy = true;
  const buttons = app.querySelectorAll('button:not([role="tab"])');
  for (const b of buttons) b.disabled = true;
  button.classList.add('busy');
  show(outcome, '', own ? 'Freighter will ask you to approve this.' : '');
  try {
    await work();
    if (own && outcome.textContent.startsWith('Freighter will')) show(outcome, '');
  } catch (error) {
    console.error(error);
    show(outcome, 'bad', explain(error));
  }
  await refreshQuietly(); // the buttons come back once the page shows what changed
  button.classList.remove('busy');
  for (const b of buttons) b.disabled = false;
  busy = false;
  if (state) loanPane.draw(); // its button may have to wait for the auction
}

const maker = (event, method, args, done) =>
  act(event.currentTarget, $('#maker-outcome'), async () => {
    const { hash } = await send(standby, wallet(), method, args);
    show($('#maker-outcome'), 'good', `${done} `, txLink(hash));
  });

/** Dollars that multiply the thin market's price by `factor`. */
function spikeCost(factor = 106) {
  return num(state.m.quote_reserve) * (Math.sqrt(factor) - 1);
}

/** Trade in the thin market until a bond is quoted at `goal`. Returns the transaction, if one was needed. */
async function setMarket(who, goal) {
  const m = await read(market, 'market');
  const [q, a] = [num(m.quote_reserve), num(m.asset_reserve)];
  if (Math.abs(q / a / goal - 1) < 0.01) return null;
  const buying = q / a < goal;
  const amount = units(buying ? Math.sqrt(q * a * goal) - q : Math.sqrt((q * a) / goal) - a);
  await mint(who, buying ? usdc : bond, amount);
  const { hash } = buying
    ? await send(market, who, 'buy', { buyer: who.publicKey(), quote_in: amount })
    : await send(market, who, 'sell', { seller: who.publicKey(), asset_in: amount });
  return hash;
}

const spikeOutcome = el('p', { class: 'outcome', role: 'status' });
$('#spike').after(spikeOutcome);
$('#spike').addEventListener('click', (event) => act(event.currentTarget, spikeOutcome, async () => {
  const who = await funded();
  const m = await read(market, 'market');
  await setMarket(who, num(m.quote_reserve) / num(m.asset_reserve) > 20 ? 1 : 106);
}));

function borrowFrom(card, pool) {
  const outcome = $('[data-outcome]', card);
  $('[data-borrow]', card).addEventListener('click', (event) => act(event.currentTarget, outcome, async () => {
    const who = await funded();
    await mint(who, bond, units(100));
    try {
      const { hash } = await send(pool, who, 'submit', submitArgs(who.publicKey(),
        [SUPPLY_COLLATERAL, bond, units(100)], [BORROW, usdc, units(1000)]));
      show(outcome, 'bad', 'Lent. The pool gave away $1,000 for about $100 of bonds. ', txLink(hash));
    } catch (error) {
      const code = errorCode(error);
      const why = {
        1205: 'Refused by Blend (error 1205). At this pool’s price, 100 bonds cannot back $1,000.',
        1206: 'Closed until the buyers used in a liquidation are replaced.',
        1207: 'This pool has been drained: nothing left to lend.',
        1220: 'The pool already holds all the bonds it may.',
      }[code];
      if (!why) throw error;
      show(outcome, code === 1205 ? 'good' : '', why);
    }
  }));
}
borrowFrom($('#plain'), plainPool);
borrowFrom($('#guarded'), guardedPool);

/** What the promise in the form would bring, before anything is locked. */
function drawOutlook() {
  const [n, p, worth] = [$('#units'), $('#price'), $('#worth')].map((input) => Number(input.value));
  $('#lock').textContent = fmt(n * p);
  $('#worth-now').textContent = `$${worth.toFixed(2)}`;
  $('#worth').style.setProperty('--at', `${(worth / $('#worth').max) * 100}%`);
  if (!state) return;
  if (!(n > 0 && p > 0)) {
    $('#gain').textContent = $('#loss').textContent = '–';
    $('#outlook-note').textContent = '';
    return;
  }
  const { terms, book, totals } = state;
  const o = outlook({
    units: n, price: p, worth, feeBps: terms.fee_bps, pot: num(totals.fee_pot),
    earning: book.filter((c) => c.notice_at === 0n).reduce((sum, c) => sum + num(c.cash), 0),
  });
  const signed = (x) => (Math.abs(x) < 0.5 ? '$0' : `${x < 0 ? '−' : '+'}$${fmt(Math.abs(x))}`);
  $('#gain').textContent = signed(o.yearlyFee);
  $('#loss').textContent = signed(o.ifCalled);
  $('#loss').className = o.ifCalled < -0.5 ? 'down' : '';
  $('#outlook-note').textContent =
    `The most you can lose is the $${fmt(o.cash)} you lock. A year of fees makes up for bonds worth ${price(o.breakEven)}. ${
      o.potSecs < 60 ? 'The fee pot is empty: you earn nothing until the pool’s operator refills it.'
        : `Fees come from a pot the operator fills; with you in, it lasts ${minutes(o.potSecs)}.`}`;
}
for (const id of ['#units', '#price', '#worth']) $(id).addEventListener('input', drawOutlook);
$('#commit').addEventListener('submit', (event) => {
  event.preventDefault();
  const outcome = $('#maker-outcome');
  act(event.submitter ?? $('#commit button'), outcome, async () => {
    const who = await funded();
    const [n, p] = [Number($('#units').value), Number($('#price').value)];
    await mint(who, usdc, units(n * p + 1));
    const { hash } = await send(standby, who, 'commit', { maker: who.publicKey(), units: units(n), price: units(p) });
    show(outcome, 'good', 'You are standing by. Your row is marked below. ', txLink(hash));
    // A liquidation may have closed the pool; with a new buyer it can open again.
    if (state.pool.status === 4) {
      await send(standby, await fundedTestWallet(), 'reopen').catch((error) => {
        if (errorCode(error) !== 20) console.error(error); // still not covered
      });
    }
  });
});

// ---- Letting a loan fail ----

let endReplay = null;
let sceneTimer;
/** Show something in the picture other than the live state, for a while or until told otherwise. */
function scene(name, ms) {
  clearTimeout(sceneTimer);
  dispatchEvent(new CustomEvent('standby-scene', { detail: name }));
  if (ms) sceneTimer = setTimeout(() => scene(null), ms);
}
const loanPane = createLoanPane({
  act, show, txLink, funded, mint, setMarket, fmt, me, scene,
  testWallet: fundedTestWallet, state: () => state, busy: () => busy,
});
$('#replay').addEventListener('click', () => {
  if (endReplay) {
    endReplay();
    return;
  }
  const title = $('#wall-title');
  const before = title.textContent;
  $('#replay').textContent = 'Stop';
  $('.live').classList.add('replaying');
  endReplay = replay({
    title, text: $('#wall-summary'), scene,
    done() {
      endReplay = null;
      $('.live').classList.remove('replaying');
      title.textContent = before;
      $('#replay').textContent = 'Watch a recorded one in 20 seconds';
      if (state) draw();
    },
  });
  // On a phone the picture is above the panel.
  $('.live').scrollIntoView({ block: 'nearest' });
});

// ---- Connecting a wallet ----

const note = $('#wallet-note');
let stopWatching;
async function use(signer) {
  own = signer;
  $('#connect').textContent = own ? 'Disconnect' : 'Connect wallet';
  if (own) {
    const address = own.publicKey();
    note.replaceChildren('You are ', el('b', { title: address }, `${address.slice(0, 4)}…${address.slice(-4)}`),
      ' in Freighter. You approve every action there.');
    stopWatching ??= await freighter.watch((next) => {
      if (own && !busy && next.publicKey() !== me()) use(next);
    });
  } else {
    stopWatching?.();
    stopWatching = undefined;
    note.textContent = 'No wallet needed: you get a test wallet that approves by itself.';
  }
  if (state) await refreshQuietly();
}
$('#connect').addEventListener('click', async () => {
  if (busy) return;
  if (own) {
    freighter.disconnect();
    await use(null);
    return;
  }
  $('#connect').disabled = true;
  try {
    const signer = await freighter.connect();
    if (signer) await use(signer);
    else {
      note.replaceChildren('Freighter is not in this browser. ',
        el('a', { href: 'https://www.freighter.app', target: '_blank', rel: 'noreferrer' }, 'Get it'),
        ', or go on with the test wallet.');
    }
  } catch (error) {
    note.textContent = error instanceof WalletError ? error.message : 'Could not reach Freighter. Try again.';
  }
  $('#connect').disabled = false;
});
use(null);
freighter.reconnect().then((signer) => signer && use(signer)).catch(console.error);

const tabs = [$('#tab-attack'), $('#tab-loan'), $('#tab-buy')];
function pick(tab) {
  for (const t of tabs) {
    t.setAttribute('aria-selected', t === tab);
    t.tabIndex = t === tab ? 0 : -1;
    $(`#${t.getAttribute('aria-controls')}`).hidden = t !== tab;
  }
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => pick(tab));
  tab.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const next = tabs.at((i + (event.key === 'ArrowRight' ? 1 : -1)) % tabs.length);
    pick(next);
    next.focus();
  });
});
pick(tabs[0]);

// ---- The recorded run ----

$('#run-note').textContent =
  `On ${new Date(deployment.finished).toLocaleDateString('en-GB', { dateStyle: 'long' })} one script ran the attack ` +
  'on both pools and then a liquidation. Every line is a transaction on testnet.';
$('#steps').append(...deployment.steps.map((s) => {
  // Steps on one of the two pools start with its name in capitals.
  const [, pool, text] = /^(?:(PLAIN|STANDBY) POOL: )?(.*)$/s.exec(s.text);
  const name = { PLAIN: 'Pool that trusts the market', STANDBY: 'Pool that trusts Standby' }[pool];
  return el('li', { class: (pool ?? '').toLowerCase() },
    el('p', {}, ...(name ? [el('b', {}, name)] : []), text[0].toUpperCase() + text.slice(1)),
    txLink(s.tx, 'Transaction'));
}));
$('#footer').append('Contract ',
  el('a', { href: `${EXPLORER}/contract/${standby}`, target: '_blank', rel: 'noreferrer' }, standby),
  '. The tokens, the thin market and this Blend deployment are for the demo; the pools run Blend’s own code. Not audited.');

// ---- Only read the chain while the app is on screen ----

let timer;
export function start() {
  if (timer) return;
  refreshQuietly();
  timer = setInterval(() => { if (!document.hidden && !busy) refreshQuietly(); }, REFRESH_MS);
}
export function stop() {
  endReplay?.();
  clearInterval(timer);
  timer = undefined;
}

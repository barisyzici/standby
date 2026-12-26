// The app: live state of a pool, the attack, a failing loan, and standing by as a buyer.
import deployment from '../deployments/testnet.json';
import {
  BORROW, SUPPLY_COLLATERAL, errorCode, num, read, send, submitArgs, units,
} from '../lib/chain.mjs';
import { outlook } from '../lib/outlook.mjs';
import { createLoanPane, replay } from './loan.js';
import { findPlace } from './place.js';
import {
  $, createAct, el, fmt, funded, fundedTestWallet, isBusy, me, mint, minutes, outside, price,
  setUpWallet, show, txLink, wallet,
} from './session.js';

const place = await findPlace();
const { standby, market, bond, usdc, plainPool, guardedPool, one, many } = place;
const app = $('#app');
const C_FACTOR = 0.9;
const REFRESH_MS = 12_000;

// ---- Reading ----

let state;
let readings = 0;
async function refresh() {
  const reading = ++readings;
  const loanRead = loanPane?.refresh() ?? Promise.resolve();
  loanRead.catch(() => {}); // awaited below, after the rest
  const [terms, quote, book, m, pool, totals, owed] = await Promise.all([
    read(standby, 'terms'),
    read(standby, 'quote'),
    read(standby, 'commitments'),
    place.demo ? read(market, 'market') : null,
    read(guardedPool, 'get_config'),
    read(standby, 'totals'),
    me() ? read(standby, 'claimable', { maker: me() }) : null,
  ]);
  await loanRead;
  if (reading !== readings) return; // a later reading is on its way
  const first = !state;
  state = { terms, quote, book, m, pool, totals, owed, now: Date.now() / 1000 };
  if (first) fillForm();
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
  const summary = quote.units_covered === 0n
    ? `No buyers yet, so this pool lends nothing. The first ${fmt(target / 16)} ${many} or more open it a little.`
    : pool.status > 1
    ? 'Closed to new loans: a liquidation used some of the buyers’ cash. It opens again when they are replaced.'
    : `${fmt(num(quote.units_covered))} of the ${fmt(target)} ${many} this pool may hold have a buyer, at ${price(num(quote.committed_price))} on average.`;
  if (!endReplay) $('#wall-summary').textContent = summary;
  dispatchEvent(new CustomEvent('standby', {
    detail: { market: marketPrice, promised: num(quote.committed_price), covered: num(quote.units_covered) / target },
  }));
  drawBuyers(book, target, Number(terms.notice_secs));

  if (place.demo) {
    const spiked = marketPrice > 20;
    $('#spike').textContent = spiked ? 'Bring the price back down' : 'Push the price up 100×';
    $('#spike-note').textContent = spiked
      ? `One bond now “costs” ${price(marketPrice)}. The pool that trusts the market believes it.`
      : `The market’s only maker has left, so a trade of about $${fmt(spikeCost(), 2)} is enough.`;
  }

  const notice = Number(terms.notice_secs);
  $('#maker-terms').textContent =
    `Earn ${terms.fee_bps / 100}% a year on the cash you lock. Leaving takes ${minutes(notice)} of notice` +
    (place.demo ? ' here; a real pool would ask for a week.' : '.');
  drawOutlook();
  drawMine(notice);
  loanPane?.draw();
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
      el('p', {}, el('b', {}, `${fmt(num(c.units))} ${many} at ${price(num(c.price))}`), el('span', {}, status)),
      el('button', { class: 'button plain', onclick: (e) => maker(e, method, { id: c.id }, done) }, label));
  });
  const { owed } = state;
  if (owed && (owed.quote > 0n || owed.asset > 0n)) {
    const things = [
      owed.quote > 0n && `$${num(owed.quote).toLocaleString('en-US', { maximumFractionDigits: 7 })} in fees`,
      owed.asset > 0n && `${fmt(num(owed.asset), 2)} ${many}`,
    ].filter(Boolean);
    promises.push(el('div', { class: 'promise' },
      el('p', {}, el('b', {}, things.join(' and ')), el('span', {}, 'Yours to collect')),
      el('button', { class: 'button plain', onclick: (e) => maker(e, 'claim', { maker: me() }, 'Collected.') }, 'Collect')));
  }
  $('#mine').replaceChildren(...promises);
}

// ---- Acting ----

const reasons = () => ({
  3: 'That price is below the lowest this pool accepts.',
  4: `That is too small: each promise must cover at least ${fmt(num(state.terms.target_units) / 16)} ${many}.`,
  5: 'Every slot is taken. Try again when a buyer leaves.',
  9: 'Your notice has not run out yet.',
  16: 'The buyers do not have enough cash left for this loan.',
  1206: 'The pool is closed until the buyers used in a liquidation are replaced.',
});
const act = createAct(app, { reasons, after: refreshQuietly, ready: () => { if (state) loanPane?.draw(); } });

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
  $('#worth-now').textContent = place.demo ? `$${worth.toFixed(2)}` : price(worth);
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
    `The most you can lose is the $${fmt(o.cash)} you lock. A year of fees makes up for ${place.demo ? 'bonds' : `a ${one}`} worth ${price(o.breakEven)}. ${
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
const loanPane = !place.demo ? null : createLoanPane({
  act, show, txLink, funded, mint, setMarket, fmt, me, scene,
  testWallet: fundedTestWallet, state: () => state, busy: isBusy,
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

setUpWallet($('#connect'), $('#wallet-note'), async () => { if (state) await refreshQuietly(); });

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
pick(tabs[place.demo ? 0 : 2]);

// ---- The recorded run, or what a pool that somebody opened consists of ----

function recordedRun() {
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
  $('#footer').append('Contract ', outside(`contract/${standby}`, standby),
    '. The tokens, the thin market and this Blend deployment are for the demo; the pools run Blend’s own code. Not audited.');
}

function openedPool() {
  $('#wall-title').textContent = `${one} pool, live`;
  document.title = `${one} pool on Standby`;
  $('.switch').hidden = true;
  $('#pane-buy h2').after(el('p', { class: 'care' }, `Anyone can open a pool for any token. Promise only a price at which you would want to own ${one}.`));
  $('#run-title').textContent = 'What this pool is made of';
  $('#run-note').textContent = 'Somebody opened it with our launch contract. Its limits cannot be changed any more.';
  $('#steps').append(...[
    ['Standby holds the buyers’ cash and sets the price', standby], ['The Blend pool that lends', guardedPool],
    [`${one}, the token people borrow against`, bond], ['The market its price comes from', market],
  ].map(([text, id]) => el('li', {}, el('p', {}, text), outside(`contract/${id}`, 'Contract'))));
  $('#footer').textContent = 'Testnet only, with demo money. Not audited.';
  $('#form-units').textContent = many;
  $('#form-every').textContent = `If you must buy every ${one}`;
  $('#form-worth').textContent = `and a ${one} is then worth `;
  $('#book-what').textContent = `${many} they must buy`;
}

/** Start the form at something this pool accepts. Once, so that it never overwrites the visitor. */
function fillForm() {
  if (place.demo) return;
  const { terms, quote } = state;
  const target = num(terms.target_units);
  const lowest = num(terms.min_price);
  const now = num(quote.market_price ?? 0n) || lowest;
  const at = Math.max(lowest, Number((now * 0.98).toPrecision(3)));
  const fine = 10 ** Math.floor(Math.log10(now) - 2);
  const set = (id, values) => Object.assign($(id), values);
  set('#units', { min: target / 16, max: target, step: 'any', value: Math.ceil(target / 4) });
  set('#price', { min: lowest, max: now * 2, step: 'any', value: at });
  set('#worth', { max: at * 1.25, step: fine, value: at / 2 });
}
if (place.demo) recordedRun();
else openedPool();

// ---- Only read the chain while the app is on screen ----

let timer;
export function start() {
  if (timer) return;
  refreshQuietly();
  timer = setInterval(() => { if (!document.hidden && !isBusy()) refreshQuietly(); }, REFRESH_MS);
}
export function stop() {
  endReplay?.();
  clearInterval(timer);
  timer = undefined;
}

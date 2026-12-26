// The page that opens a pool: a form, what it means, and one call to the launch contract.
import '@fontsource-variable/archivo/wdth.css';
import launched from '../deployments/launch.json';
import { WalletError, read, send, units } from '../lib/chain.mjs';
import { outlook } from '../lib/outlook.mjs';
import { $, createAct, el, fmt, funded, minutes, outside, price, setUpWallet, show, txLink } from './session.js';

const { launch } = launched;
const form = $('#plan');
const field = (id) => $(`#${id}`).value.trim();
const number = (id) => Number(field(id));

// ---- What the plan means, while it is being written ----

function check() {
  const lowest = $('#lowest');
  lowest.setCustomValidity(number('lowest') > number('start')
    ? 'This is above today’s price, so nobody could promise a fair one.' : '');
  return form.checkValidity();
}

function draw() {
  const ok = check();
  const set = (id, text) => { $(id).textContent = ok ? text() : '–'; };
  const at = number('start');
  const o = outlook({
    units: number('target'), price: at, worth: 0, feeBps: number('fee') * 100, pot: number('pot'), earning: 0,
  });
  set('#m-cash', () => `$${fmt(o.cash)}`);
  set('#m-loan', () => price((at * number('factor')) / 100));
  set('#m-fee', () => `$${fmt(o.yearlyFee)} a year`);
  set('#m-pot', () => minutes(o.potSecs));
}
form.addEventListener('input', draw);
draw();

// ---- Opening it ----

const reasons = () => ({
  1: 'The contract did not accept these terms. Check the numbers.',
  104: 'That price is too high for the demo market.',
});
const act = createAct(document, {
  reasons, after: async () => {}, lost: 'reload this page in a minute, and your pool is listed below if it did.',
});

const MINE = 'standby-opened-pools';
const mine = () => JSON.parse(localStorage.getItem(MINE) ?? '[]');
const linkTo = (standby) => new URL(`./?pool=${standby}#app`, location.href).href;

const remember = (symbol, standby) =>
  localStorage.setItem(MINE, JSON.stringify([{ symbol, standby }, ...mine()].slice(0, 20)));

// The number that fixes the new addresses is kept until the pool is known to exist. If the answer
// is lost on the way, even with the page closed, the pool can still be found.
const PENDING = 'standby-opening-pool';
async function lookUp({ operator, salt }) {
  const standby = await read(launch, 'address', { operator, salt: Uint8Array.from(salt) });
  return read(launch, 'opened', { standby });
}
async function open(who, args) {
  const pending = { operator: args.operator, salt: [...args.salt], symbol: args.symbol, at: Date.now() };
  localStorage.setItem(PENDING, JSON.stringify(pending));
  let opened;
  try {
    opened = await send(launch, who, 'open_demo', args);
  } catch (error) {
    if (!(error instanceof WalletError)) {
      const result = await lookUp(pending).catch(() => null);
      if (result) opened = { result, hash: null };
    }
    if (!opened) throw error;
  }
  localStorage.removeItem(PENDING);
  remember(args.symbol, opened.result.standby);
  return opened;
}
async function findPending() {
  const pending = JSON.parse(localStorage.getItem(PENDING) ?? 'null');
  if (!pending) return;
  const found = await lookUp(pending);
  if (found) remember(pending.symbol, found.standby);
  // A transaction that has not arrived within its time limit never will.
  if (found || Date.now() - pending.at > 600_000) localStorage.removeItem(PENDING);
  drawMine();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!check()) return;
  act($('#go'), $('#outcome'), async () => {
    const symbol = field('symbol').toUpperCase();
    const plan = {
      name: `${symbol} pool`,
      target_units: units(number('target')),
      min_price: units(number('lowest')),
      notice_secs: BigInt(field('notice')),
      fee_bps: Math.round(number('fee') * 100),
      c_factor: Math.round(number('factor') * 100_000),
      fee_pot: units(number('pot')),
    };
    const start = units(number('start'));
    const name = field('name');
    const who = await funded();
    const { result, hash } = await open(who, {
      operator: who.publicKey(), salt: crypto.getRandomValues(new Uint8Array(32)), name, symbol, price: start, plan,
    });
    show($('#outcome'), '');
    finish(symbol, result, hash);
  });
});

function finish(symbol, { standby, pool }, hash) {
  $('#done-title').textContent = `Your ${symbol} pool is open`;
  $('#link').value = linkTo(standby);
  $('#visit').href = linkTo(standby);
  $('#proof').replaceChildren('See ', ...(hash ? [txLink(hash, 'the transaction'), ', '] : []),
    outside(`contract/${pool}`, 'the pool'), ' and ', outside(`contract/${standby}`, 'its Standby contract'), '.');
  form.hidden = true;
  $('#done').hidden = false;
  $('#done').focus({ preventScroll: true });
  scrollTo({ top: 0, behavior: 'smooth' });
  drawMine();
}

$('#copy').addEventListener('click', async () => {
  $('#link').select();
  try {
    await navigator.clipboard.writeText($('#link').value);
    $('#copy').textContent = 'Copied';
    setTimeout(() => { $('#copy').textContent = 'Copy'; }, 2000);
  } catch { /* it is selected, so the visitor can copy it */ }
});

function drawMine() {
  $('#yours').hidden = !mine().length;
  $('#yours ul').replaceChildren(...mine().map(({ symbol, standby }) => el('li', {},
    el('a', { href: linkTo(standby) }, `${symbol} pool`), ` ${standby.slice(0, 4)}…${standby.slice(-4)}`)));
}
drawMine();
findPending().catch(console.error);

setUpWallet($('#connect'), $('#wallet-note'), async () => {});

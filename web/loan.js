// "Fail a loan": the visitor's own loan goes bad and the buyers' cash repays it.
// Where they are in it is read from the chain, so that leaving or reloading loses nothing.
import deployment from '../deployments/testnet.json';
import {
  BORROW, SUPPLY_COLLATERAL, errorCode, num, read, send, server, submitArgs, units,
} from '../lib/chain.mjs';
import { auctionOf, events, openAuction, unitsFor } from '../lib/liquidation.mjs';

const { standby, bond, usdc, guardedPool: pool } = deployment.contracts;
const $ = (selector) => document.querySelector(selector);

const BONDS = 1000;
const LOAN = 250; // small beside the bonds, so that the auction pays for it within minutes
const CRASH = 0.2;
const C_FACTOR = 0.9;
const LEDGER_SECS = 5;
const RISING = 200; // Blend's auction offers 1/200 more of the collateral every ledger

const TOO_DEAR = 17;
const STEPS = ['borrow', 'crash', 'auction', 'settle'];

/** Everything this pane needs to know about the visitor's loan. */
export async function readLoan(address) {
  if (!address) return { debt: 0, bonds: 0, auction: null };
  const [positions, assets, reserve, auction, ledger] = await Promise.all([
    read(pool, 'get_positions', { address }), read(pool, 'get_reserve_list'),
    read(pool, 'get_reserve', { asset: usdc }), auctionOf(pool, address), server.getLatestLedger(),
  ]);
  const held = (side, asset) => num(new Map(positions[side]).get(assets.indexOf(asset)) ?? 0n);
  return {
    debt: held('liabilities', usdc) * (Number(reserve.data.d_rate) / 1e12),
    bonds: held('collateral', bond),
    auction,
    ledger: ledger.sequence,
    at: Date.now(),
  };
}

/**
 * `app` lends what the panes share: act, show, txLink, funded, mint, setMarket, fmt, me, state, scene.
 */
export function createLoanPane(app) {
  const { fmt, show, txLink } = app;
  const [button, outcome] = [$('#loan-go'), $('#loan-outcome')];
  let loan;
  let seen = null; // the auction last seen, to notice when somebody else settles it
  let ready = Infinity;

  const stepOf = () => {
    if (!loan || loan.debt < 0.01) return 'borrow';
    if (loan.auction) return 'settle';
    const worth = loan.bonds * num(app.state().quote.pool_price ?? 0n) * C_FACTOR;
    return worth < loan.debt ? 'auction' : 'crash';
  };

  function settled({ cost, units: bought, bounty }, hash, byMe) {
    seen = null;
    app.scene('paid', 9000);
    show(outcome, 'good',
      `Paid. The buyers bought ${fmt(num(bought))} of your bonds and the pool got its $${fmt(num(cost), 2)} back. ` +
      `The lenders lost nothing, the rest of your bonds stay yours, and ${byMe ? 'you' : 'a keeper'} earned ` +
      `$${fmt(num(bounty), 2)} for settling. `, txLink(hash));
  }

  /** Somebody else, such as the keeper, may settle the auction first. */
  async function noticeSettlement() {
    if (seen?.address !== app.me()) seen = null;
    if (loan.auction) seen = { address: app.me(), block: loan.auction.block };
    else if (seen) {
      const { address, block } = seen;
      for await (const { topics, value, tx } of events([standby], block)) {
        if (topics[0] === 'settled' && topics[1] === address) return settled(value, tx, false);
      }
    }
  }

  function draw() {
    const step = stepOf();
    const at = STEPS.indexOf(step);
    [...$('#loan-steps').children].forEach((item, i) => {
      item.className = i < at ? 'done' : '';
      if (i === at) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    const [label, words] = {
      borrow: [`Borrow $${LOAN}`,
        `You put in ${fmt(BONDS)} bonds, worth about $${fmt(BONDS)}, and take $${LOAN} from the lenders.`],
      crash: ['Crash the market',
        `You owe $${fmt(loan?.debt ?? 0, 2)}. Now sell into the thin market until a bond is quoted at $${CRASH.toFixed(2)}.`],
      auction: ['Open the auction',
        `At this price your ${fmt(loan?.bonds ?? 0)} bonds no longer cover $${fmt(loan?.debt ?? 0, 2)}. Anyone may now put them up for auction.`],
      settle: ['Settle with the buyers’ cash', ''],
    }[step];
    $('#loan-label').textContent = label;
    $('#loan-wait').hidden = step !== 'settle';
    if (step === 'settle') {
      const { auction, debt } = loan;
      const { terms, book, now } = app.state();
      const offered = num(new Map(auction.lot).get(bond));
      const cash = debt * 1e7 * (1 + terms.bounty_bps / 10_000);
      const needed = unitsFor(book, cash, now, Number(terms.notice_secs)) / 1e7;
      ready = needed <= offered ? auction.block + Math.ceil((needed / offered) * RISING) + 1 : Infinity;
      loan.offered = offered;
      loan.needed = needed;
      tick();
    } else {
      $('#loan-note').textContent = words;
      if (!app.busy()) button.disabled = false;
    }
  }

  /** Between two readings of the chain, count on at the usual pace. */
  function tick() {
    if (!loan?.auction || stepOf() !== 'settle') return;
    const ledger = loan.ledger + (Date.now() - loan.at) / 1000 / LEDGER_SECS;
    const share = Math.min(1, Math.max(0, (ledger - loan.auction.block) / RISING));
    const left = (ready - ledger) * LEDGER_SECS;
    const possible = Number.isFinite(ready);
    $('#loan-note').textContent = !possible
      ? 'The buyers do not have enough cash left for this loan. It can be settled once others step in.'
      : left > 0
        ? `The auction offers a few more bonds every five seconds. The buyers pay once it offers ${fmt(loan.needed)}.`
        : `The auction now offers enough bonds for the buyers to pay your whole debt.`;
    $('#loan-offer').textContent = `${fmt(share * loan.offered)} bonds offered`;
    $('#loan-clock').textContent = !possible ? '' : left > 0
      ? `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} left` : 'Ready';
    $('#loan-bar').style.width = `${possible ? Math.min(100, (share * loan.offered / loan.needed) * 100) : 0}%`;
    if (!app.busy()) button.disabled = !(left <= 0);
  }
  setInterval(() => { if (!$('#pane-loan').hidden && !document.hidden) tick(); }, 1000);

  const work = {
    async borrow() {
      const who = await app.funded();
      await app.setMarket(who, 1);
      const more = Math.max(0, BONDS - loan.bonds); // bonds left from an earlier round count too
      if (more > 0) await app.mint(who, bond, units(more));
      const { hash } = await send(pool, who, 'submit', submitArgs(who.publicKey(),
        ...(more > 0 ? [[SUPPLY_COLLATERAL, bond, units(more)]] : []), [BORROW, usdc, units(LOAN)]));
      show(outcome, '', `You have the $${LOAN}. `, txLink(hash));
    },
    async crash() {
      const hash = await app.setMarket(await app.funded(), CRASH);
      app.scene('fall', 4000);
      show(outcome, '', 'The market fell by 80%. ', ...(hash ? [txLink(hash)] : []));
    },
    async auction() {
      const who = await app.funded();
      const opened = await openAuction(pool, who, who.publicKey());
      if (opened) show(outcome, '', 'The auction is open. ', txLink(opened.hash));
      else show(outcome, '', 'The price has recovered, so your loan is healthy again.');
    },
    async settle() {
      const who = await app.funded();
      const me = who.publicKey();
      try {
        const { result, hash } = await send(standby, who, 'settle', { keeper: me, borrower: me, percent: 100 });
        settled(result, hash, true);
      } catch (error) {
        if (errorCode(error) !== TOO_DEAR) throw error;
        show(outcome, '', 'Not quite yet: the auction must offer a little more. Try again in a few seconds.');
        return;
      }
      // Leave the shared market as it was for the next visitor. The loan is settled either way.
      await app.setMarket(await app.testWallet(), 1).catch(console.error);
    },
  };
  button.addEventListener('click', () => {
    const step = stepOf();
    app.act(button, outcome, work[step]);
  });

  return {
    async refresh() {
      loan = await readLoan(app.me());
      await noticeSettlement();
    },
    draw,
  };
}

// ---- The recorded liquidation, played in seconds ----

const { observed } = deployment;
const ADA = { bonds: 20_000, loan: 5_000 }; // from the recorded run
const REPLAY = [
  ['rest', 3.6, 'Ada borrows $5,000', () => `She puts in ${ADA.bonds.toLocaleString('en-US')} bonds. The buyers’ cash stands behind them.`],
  ['fall', 4.2, `The market falls to $${observed.crashedMarket.toFixed(2)}`, () => 'Her bonds no longer cover her loan.'],
  ['wait', 5.5, 'The auction opens', (t) => `${Math.round(t * observed.bought).toLocaleString('en-US')} bonds offered, more every five seconds.`],
  ['paid', 5.5, 'The buyers pay', () => `They buy ${Math.round(observed.bought).toLocaleString('en-US')} bonds at the prices they promised. The pool has its $5,000 back.`],
];

/** Play the recorded liquidation over the live picture. Returns a function that ends it. */
export function replay({ title, text, scene, done }) {
  let frame;
  let current = -1;
  const started = performance.now();
  const end = () => { cancelAnimationFrame(frame); scene(null); done(); };
  const step = (now) => {
    let t = Math.max(0, now - started) / 1000;
    let i = 0;
    while (i < REPLAY.length && t >= REPLAY[i][1]) t -= REPLAY[i++][1];
    if (i === REPLAY.length) return end();
    const [name, secs, heading, words] = REPLAY[i];
    if (i !== current) {
      current = i;
      scene(name);
      title.textContent = heading;
    }
    const said = words(Math.min(1, t / (secs - 1)));
    if (text.textContent !== said) text.textContent = said;
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return end;
}

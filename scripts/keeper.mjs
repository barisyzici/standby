// The keeper: watches every loan of a Standby pool, opens an auction when one fails and settles it
// with the makers' cash as soon as that pays the debt. It earns the bounty for it.
//
//   npm run keeper            keeps watching
//   npm run keeper -- --once  looks once and stops
//   STANDBY=C… npm run keeper watches another pool, by its Standby contract
//
// It signs with KEEPER_SECRET, or with a testnet wallet of its own kept in .secrets/keeper.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Keypair } from '@stellar/stellar-sdk';
import { EXPLORER, ensureAccount, errorCode, num, read, send, server } from '../lib/chain.mjs';
import { auctionOf, events, openAuction } from '../lib/liquidation.mjs';

const root = new URL('../', import.meta.url);
const once = process.argv.includes('--once');
const every = Number(process.env.EVERY ?? 10) * 1000;
const deployment = JSON.parse(await readFile(new URL('deployments/testnet.json', root)));
const standby = process.env.STANDBY ?? deployment.contracts.standby;
const [pool, { quote: usdc }] = await Promise.all([read(standby, 'pool'), read(standby, 'terms')]);
if (!pool) throw new Error('This Standby contract protects no pool yet.');

const say = (text) => console.log(`${new Date().toISOString().slice(11, 19)}  ${text}`);
const link = (hash) => `\n          ${EXPLORER}/tx/${hash}`;
const short = (address) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- What it remembers: its wallet and, per pool, who has borrowed ----

const file = new URL('.secrets/keeper.json', root);
const memory = await readFile(file, 'utf8').then(JSON.parse, () => ({}));
memory.secret ??= Keypair.random().secret();
memory.pools ??= {};
const mine = memory.pools[pool] ??= { ledger: 0, borrowers: [] };
const borrowers = new Set(mine.borrowers);
async function remember() {
  mine.borrowers = [...borrowers];
  await mkdir(new URL('.secrets/', root), { recursive: true });
  await writeFile(file, JSON.stringify(memory, null, 2), { mode: 0o600 });
}
const keeper = Keypair.fromSecret(process.env.KEEPER_SECRET ?? memory.secret);
await remember();
await ensureAccount(keeper.publicKey());

/** Add whoever borrowed since the last look. The server keeps about a week of history. */
async function findBorrowers() {
  const { latestLedger, oldestLedger } = await server.getHealth();
  if (mine.ledger >= latestLedger) return;
  if (mine.ledger && mine.ledger < oldestLedger) say('Away for over a week: loans taken in between may be missing.');
  for await (const { topics } of events([pool], Math.max(mine.ledger + 1, oldestLedger + 100))) {
    if (topics[0] === 'borrow' || topics[0] === 'flash_loan') borrowers.add(topics[2]);
  }
  mine.ledger = latestLedger;
}

// ---- One loan ----

const NOT_ENOUGH_BUYERS = 16;
const TOO_DEAR = 17;
const waiting = new Set();

async function look(borrower) {
  if (!(await auctionOf(pool, borrower))) {
    waiting.delete(borrower);
    const { liabilities } = await read(pool, 'get_positions', { address: borrower });
    if (![...liabilities].length) {
      borrowers.delete(borrower); // it comes back with its next loan
      return;
    }
    const opened = await openAuction(pool, keeper, borrower);
    if (opened) say(`${short(borrower)} can no longer cover its loan: auction opened${link(opened.hash)}`);
    return;
  }
  // All of it if the makers have the cash, or else as much as they can pay.
  for (const percent of [100, 50, 25, 10]) {
    try {
      const { result, hash } = await send(standby, keeper, 'settle', { keeper: keeper.publicKey(), borrower, percent });
      waiting.delete(borrower);
      say(`${short(borrower)} settled: makers paid ${num(result.cost)} for ${num(result.units)} units, ` +
        `bounty ${num(result.bounty)}${link(hash)}`);
      return;
    } catch (error) {
      if (errorCode(error) === TOO_DEAR) {
        if (!waiting.has(borrower)) say(`${short(borrower)} is in auction: waiting until it offers enough`);
        waiting.add(borrower);
        return;
      }
      if (errorCode(error) !== NOT_ENOUGH_BUYERS || percent === 10) throw error;
    }
  }
}

/** Open the pool again if a liquidation closed it and other makers have stepped in. */
async function reopenIfCovered() {
  const { status } = await read(pool, 'get_config');
  if (status !== 4) return;
  try {
    const { hash } = await send(standby, keeper, 'reopen');
    say(`Covered again: pool reopened${link(hash)}`);
  } catch (error) {
    if (errorCode(error) !== 20) throw error; // NotCovered
  }
}

// ---- Watching ----

const problem = (what) => (error) => say(`${what}: ${String(error?.message ?? error).split('\n')[0]}`);

async function round() {
  await findBorrowers();
  // One after the other: they share this wallet's sequence number.
  for (const borrower of [...borrowers]) await look(borrower).catch(problem(short(borrower)));
  await reopenIfCovered();
  await remember();
}

say(`Keeper ${short(keeper.publicKey())} watches pool ${short(pool)}`);
if (once) {
  await round();
  say(`${borrowers.size} open loans, ${num(await read(usdc, 'balance', { id: keeper.publicKey() }))} dUSD earned so far`);
} else {
  for (let first = true; ; first = false) {
    await round().catch(problem('Could not look'));
    if (first) say(`${borrowers.size} open loans, looking every ${every / 1000} seconds`);
    await pause(every);
  }
}

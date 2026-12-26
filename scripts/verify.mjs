// Checks the claims in the README on Stellar testnet, and one on mainnet. Sends nothing.
//
//   npm run verify
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Contract, rpc } from '@stellar/stellar-sdk';
import { num, read, server, stellar } from '../lib/chain.mjs';

const root = new URL('../', import.meta.url);
const HORIZON = 'https://horizon-testnet.stellar.org';
const d = JSON.parse(await readFile(new URL('deployments/testnet.json', root)));
const { standby, market, bond, usdc, guardedPool, plainPool } = d.contracts;

let failures = 0;
async function check(claim, test) {
  let ok = false, note = '';
  try {
    const answer = await test();
    ok = answer === true || answer?.ok === true;
    note = answer?.note ?? '';
  } catch (error) {
    note = String(error.message ?? error).split('\n')[0];
  }
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${claim}${note ? ` (${note})` : ''}`);
}

const sha = async (path) =>
  createHash('sha256').update(await readFile(new URL(path, root))).digest('hex');
const codeOf = async (id) => createHash('sha256').update(await server.getContractWasmByContractId(id)).digest('hex');
const transaction = async (key) => {
  const { tx } = d.steps.find((s) => s.key === key);
  const response = await fetch(`${HORIZON}/transactions/${tx}`);
  if (!response.ok) throw new Error(`transaction ${tx} not found`);
  return response.json();
};

console.log(`Run of ${d.finished}\n`);
const [ours, blend, standbyCode, guardedCode, plainCode] = await Promise.all([
  sha('wasm/standby.wasm'), sha('vendor/blend/pool.wasm'),
  codeOf(standby), codeOf(guardedPool), codeOf(plainPool),
]);
await check('The deployed Standby contract is the one in wasm/standby.wasm', () => ours === standbyCode);
await check('Both pools run Blend’s own v2 code, unmodified', () =>
  blend === d.wasm.blendPool && guardedCode === blend && plainCode === blend);

// Blend's v2.1 pool factory on mainnet keeps the hash of the pool code it deploys in its storage.
const MAINNET = 'https://mainnet.sorobanrpc.com';
const BLEND_FACTORY = 'CACUXRNBUFV7BFPKUDLVJFQI6H7EHHNSJPOFJSCWJCYUUYMORM6C63AL';
await check('Blend v2.1 on mainnet opens pools with that same code', async () => {
  const { entries } = await new rpc.Server(MAINNET, { timeout: 20_000 })
    .getLedgerEntries(new Contract(BLEND_FACTORY).getFootprint());
  const { storage } = entries[0].val.contractData.val.instance;
  return storage.some(({ val }) => Buffer.from(val.toXDR()).toString('hex').includes(blend));
});

const [guarded, plain, admin] = await Promise.all([
  read(guardedPool, 'get_config'), read(plainPool, 'get_config'), read(guardedPool, 'get_admin'),
]);
await check('One pool reads its prices from Standby, the other from the market', () =>
  guarded.oracle === standby && plain.oracle === market);
await check('Both pools have the same limits for the collateral', async () => {
  const [a, b] = await Promise.all([guardedPool, plainPool].map((p) => read(p, 'get_reserve', { asset: bond })));
  return ['c_factor', 'l_factor', 'supply_cap'].every((k) => a.config[k] === b.config[k]);
});
await check('Nobody but Standby can change the Standby pool', () => admin === standby);

const { launch } = JSON.parse(await readFile(new URL('deployments/launch.json', root)));
await check('New pools are opened by the contract in wasm/launch.wasm, with the same Standby code', async () => {
  const [code, config, here] = await Promise.all([codeOf(launch), read(launch, 'config'), sha('wasm/launch.wasm')]);
  return code === here && Buffer.from(config.standby).toString('hex') === ours && config.factory === d.contracts.factory;
});

for (const { key, text } of d.steps) {
  await check(text, async () => (await transaction(key)).successful === (key !== 'refused'));
}

await check('The plain pool is still owed the attacker’s loan', async () => {
  const p = await read(plainPool, 'get_positions', { address: d.accounts.attacker });
  const owed = new Map(p.liabilities).get(1) ?? 0n;
  return { ok: num(owed) > 399_000, note: `${num(owed).toLocaleString('en-US')} dUSD in debt tokens` };
});
await check('The Standby pool is owed nothing by Ada or the attacker', async () => {
  const all = await Promise.all([d.accounts.ada, d.accounts.attacker].map((address) => read(guardedPool, 'get_positions', { address })));
  return all.every((p) => new Map(p.liabilities).size === 0);
});
await check('Standby holds at least the cash its buyers have promised', async () => {
  const [held, book] = await Promise.all([read(usdc, 'balance', { id: standby }), read(standby, 'commitments')]);
  const cash = book.reduce((sum, c) => sum + c.cash, 0n);
  return { ok: held >= cash, note: `${num(held).toLocaleString('en-US')} held, ${num(cash).toLocaleString('en-US')} promised` };
});
await check('Right now the pool’s price is no higher than the market’s or the buyers’', async () => {
  const [q, p] = await Promise.all([read(standby, 'quote'), read(standby, 'lastprice', { asset: stellar(bond) })]);
  return {
    ok: p.price <= q.market_price && p.price <= (q.committed_price || 1n),
    note: `pool ${num(p.price)}, market ${num(q.market_price)}, buyers ${num(q.committed_price)}`,
  };
});

console.log(failures ? `\n${failures} check(s) failed` : '\nEverything checks out');
process.exitCode = failures ? 1 : 0;

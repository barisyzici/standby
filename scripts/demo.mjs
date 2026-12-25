// Deploys two Blend v2 pools to Stellar testnet that differ only in their price source, runs the
// same attack on both, then liquidates a loan into the makers' cash. Every step is a real
// transaction; their hashes are written to deployments/testnet.json.
//
//   npm run demo                       about 10 minutes; needs only internet access
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import {
  BASE_FEE, Contract, Keypair, Operation, TransactionBuilder, contract, hash, rpc,
} from '@stellar/stellar-sdk';
import {
  BORROW, EXPLORER, NETWORK, SUPPLY, SUPPLY_COLLATERAL, client, contractAddress, errorCode,
  num, options, read, send, server, stellar, submitArgs, txHash, units,
} from '../lib/chain.mjs';

const root = new URL('../', import.meta.url);
const out = process.env.OUT ?? 'deployments/testnet.json';

// Blend's own code, by the hashes it is installed under on testnet (see vendor/blend/README.md).
const BLEND = {
  pool: 'a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e',
  poolFactory: '31328050548831f63d2b72e37bcfd0bb7371b7907135755dbe09ed434d755ca9',
  backstop: 'c1f4502a757e25c611f5a159bc1ab0eef64085adac6c68123dca66e87faffbc2',
  comet: '8abc28913035c07411ed5d134e6bfeab4723d97ddd4d1a22a0605d35c94d1a36',
};
const TARGET = units(100_000);
const NOTICE_SECS = 1200n;
const MAX_I64 = 9_223_372_036_854_775_807n;

const started = Date.now();
const steps = [];
const say = (text) => console.log(`[${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s] ${text}`);
const money = (i) => num(i).toLocaleString('en-US', { maximumFractionDigits: 4 });

/** Run a step of the story, print it and keep its transaction hash. */
async function step(key, text, call) {
  const { result, hash: tx } = await call;
  steps.push({ key, text, tx });
  say(`${text}\n        ${EXPLORER}/tx/${tx}`);
  return result;
}

async function account() {
  const keypair = Keypair.random();
  for (let attempt = 1; ; attempt++) {
    try {
      await server.fundAddress(keypair.publicKey());
      return keypair;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function submitOperation(keypair, operation) {
  const source = await server.getAccount(keypair.publicKey());
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(operation).setTimeout(60).build();
  const ready = await server.prepareTransaction(tx);
  ready.sign(keypair);
  return settle(await server.sendTransaction(ready));
}

async function settle(sent) {
  if (sent.status === 'ERROR') throw new Error(`transaction refused: ${JSON.stringify(sent.errorResult)}`);
  return { ...(await server.pollTransaction(sent.hash, { attempts: 40 })), hash: sent.hash };
}

async function install(keypair, name) {
  const wasm = await readFile(new URL(`wasm/${name}.wasm`, root));
  const done = await submitOperation(keypair, Operation.uploadContractWasm({ wasm }));
  if (done.status !== 'SUCCESS') throw new Error(`could not install ${name}`);
  return Buffer.from(hash(wasm)).toString('hex');
}

async function deploy(keypair, wasmHash, args, salt = randomBytes(32)) {
  const tx = await contract.Client.deploy(args, { ...options(keypair), wasmHash, salt });
  const sent = await tx.signAndSend();
  return { id: sent.result.options.contractId, hash: txHash(sent) };
}

/**
 * Send a call that the contract will refuse, so that the refusal is on the ledger. Wallets never
 * send such a transaction, because its simulation fails; this borrows the resources of the same
 * call with a small amount.
 */
async function sendRefused(contractId, keypair, method, small, large) {
  const spec = (await client(contractId)).spec;
  const build = async (args) => {
    const source = await server.getAccount(keypair.publicKey());
    return new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK })
      .addOperation(new Contract(contractId).call(method, ...spec.funcArgsToScVals(method, args)))
      .setTimeout(60).build();
  };
  const simulated = await server.simulateTransaction(await build(small));
  if (rpc.Api.isSimulationError(simulated)) throw new Error(simulated.error);
  const args = spec.funcArgsToScVals(method, large);
  const func = (await build(large)).operations[0].func;
  const auth = simulated.result.auth;
  for (const entry of auth) entry.rootInvocation.function.contractFn.args = args;
  const source = await server.getAccount(keypair.publicKey());
  const tx = new TransactionBuilder(source, {
    fee: String(BigInt(simulated.minResourceFee) + 100_000n), networkPassphrase: NETWORK,
  }).addOperation(Operation.invokeHostFunction({ func, auth }))
    .setSorobanData(simulated.transactionData.build()).setTimeout(60).build();
  tx.sign(keypair);
  const done = await settle(await server.sendTransaction(tx));
  if (done.status !== 'FAILED') throw new Error(`expected a refusal, got ${done.status}`);
  return done;
}

// ---- Accounts and code ----

say('Creating funded test accounts and installing contracts');
const [operator, plainOperator, marketMaker, lender, maker1, maker2, maker3, ada, attacker, keeper] =
  await Promise.all(Array.from({ length: 10 }, account));
const [standbyHash, marketHash, tokenHash] = await Promise.all([
  install(operator, 'standby'), install(marketMaker, 'demo_market'), install(maker1, 'demo_token'),
]);

const token = (who, name, symbol) => deploy(who, tokenHash, { name, symbol }).then((d) => d.id);
const [bond, usdc, blnd] = await Promise.all([
  token(maker1, 'Demo tokenized bond', 'tBOND'),
  token(maker2, 'Demo USD', 'dUSD'),
  token(maker3, 'Demo BLND', 'dBLND'),
]);
const mint = (who, id, amount) => send(id, who, 'mint', { to: who.publicKey(), amount: units(amount) });

const market = (await deploy(marketMaker, marketHash, {
  maker: marketMaker.publicKey(), asset: bond, quote: usdc,
})).id;
const terms = {
  operator: operator.publicKey(), asset: bond, quote: usdc, reference: market,
  target_units: TARGET, min_price: units(0.9), notice_secs: NOTICE_SECS, fee_bps: 400, bounty_bps: 50,
};
const standby = (await deploy(operator, standbyHash, { terms })).id;
say(`Standby is ${standby}`);

// ---- Blend v2: its own code, our own deployment ----

say('Deploying Blend v2 and two pools');
const comet = (await deploy(operator, BLEND.comet, null)).id;
const backstopSalt = randomBytes(32);
const backstop = contractAddress(operator.publicKey(), backstopSalt);
const factory = (await deploy(operator, BLEND.poolFactory, {
  pool_init_meta: { backstop, blnd_id: blnd, pool_hash: Buffer.from(BLEND.pool, 'hex') },
})).id;
await deploy(operator, BLEND.backstop, {
  backstop_token: comet, emitter: operator.publicKey(), blnd_token: blnd, usdc_token: usdc,
  pool_factory: factory, drop_list: [],
}, backstopSalt);
for (const who of [operator, plainOperator]) {
  await Promise.all([mint(who, blnd, 2_000_000)]);
  await mint(who, usdc, 100_000);
}
await send(comet, operator, 'init', {
  controller: operator.publicKey(), tokens: [blnd, usdc], weights: [8_000_000n, 2_000_000n],
  balances: [units(1000), units(25)], swap_fee: 30_000n,
});
for (const who of [operator, plainOperator]) {
  await send(comet, who, 'join_pool', {
    pool_amount_out: units(30_000), max_amounts_in: [units(1_000_000), units(50_000)], user: who.publicKey(),
  });
}

async function makePool(admin, name, oracle) {
  const deployed = await send(factory, admin, 'deploy', {
    admin: admin.publicKey(), name, salt: randomBytes(32), oracle, backstop_take_rate: 1_000_000,
    max_positions: 4, min_collateral: 0n,
  });
  const pool = deployed.result;
  const rates = {
    decimals: 7, util: 8_000_000, max_util: 9_500_000, r_base: 100_000, r_one: 500_000,
    r_two: 5_000_000, r_three: 15_000_000, reactivity: 20, enabled: true,
  };
  const reserves = [
    [bond, { ...rates, index: 0, c_factor: 9_000_000, l_factor: 0, supply_cap: TARGET }],
    [usdc, { ...rates, index: 1, c_factor: 0, l_factor: 10_000_000, supply_cap: MAX_I64 }],
  ];
  for (const [asset, metadata] of reserves) {
    await send(pool, admin, 'queue_set_reserve', { asset, metadata });
    await send(pool, admin, 'set_reserve', { asset });
  }
  await send(backstop, admin, 'deposit', {
    from: admin.publicKey(), pool_address: pool, amount: units(25_000),
  });
  await send(pool, admin, 'set_status', { pool_status: 0 });
  return pool;
}
const [guardedPool, plainPool] = await Promise.all([
  makePool(operator, 'Standby pool', standby),
  makePool(plainOperator, 'Plain pool', market),
]);
await mint(lender, usdc, 1_000_000);
for (const pool of [plainPool, guardedPool]) {
  await send(pool, lender, 'submit', submitArgs(lender.publicKey(), [SUPPLY, usdc, units(500_000)]));
}
say(`Plain pool ${plainPool}, Standby pool ${guardedPool}; each holds 500,000 dUSD from lenders`);

// ---- The story ----

await Promise.all([
  mint(maker1, usdc, 100_000), mint(maker2, usdc, 100_000), mint(maker3, usdc, 100_000),
  mint(ada, bond, 20_000), mint(attacker, bond, 10_000), mint(marketMaker, usdc, 5_000),
]);
await Promise.all([mint(marketMaker, bond, 5_000), mint(attacker, usdc, 100)]);
await send(market, marketMaker, 'add', { asset_in: units(5_000), quote_in: units(5_000) });

await step('fund', 'The pool operator funds the makers’ commitment fees with 1,000 dUSD',
  send(standby, operator, 'fund_fees', { from: operator.publicKey(), amount: units(1_000) }));
await step('commit1', 'Maker 1 locks 59,400 dUSD: will buy 60,000 tBOND at 0.99',
  send(standby, maker1, 'commit', { maker: maker1.publicKey(), units: units(60_000), price: units(0.99) }));
await step('commit2', 'Maker 2 locks 38,800 dUSD: will buy 40,000 tBOND at 0.97',
  send(standby, maker2, 'commit', { maker: maker2.publicKey(), units: units(40_000), price: units(0.97) }));
await send(guardedPool, operator, 'propose_admin', { new_admin: standby });
await step('bind', 'Standby becomes the pool’s admin: its limits can no longer be changed',
  send(standby, operator, 'bind_pool', { pool: guardedPool }));
await step('loan', 'Ada borrows 5,000 dUSD against 20,000 tBOND from the Standby pool',
  send(guardedPool, ada, 'submit',
    submitArgs(ada.publicKey(), [SUPPLY_COLLATERAL, bond, units(20_000)], [BORROW, usdc, units(5_000)])));

await step('walk', 'The market’s only maker withdraws 99.99% of its liquidity',
  send(market, marketMaker, 'walk_away', { bps: 9_999n }));
await step('spike', 'The attacker buys tBOND for 4.65 dUSD',
  send(market, attacker, 'buy', { buyer: attacker.publicKey(), quote_in: units(4.65) }));
const spiked = await read(standby, 'quote');
say(`Market price of tBOND: ${money(spiked.market_price)}. Standby’s price: ${money(spiked.pool_price)}`);

const me = attacker.publicKey();
const attack = (borrow) => submitArgs(me, [SUPPLY_COLLATERAL, bond, units(5_000)], [BORROW, usdc, borrow]);
await step('drain', 'PLAIN POOL: 400,000 dUSD borrowed against 5,000 tBOND worth about 5,000',
  send(plainPool, attacker, 'submit', attack(units(400_000))));
let code;
try {
  await send(guardedPool, attacker, 'submit', attack(units(400_000)));
} catch (error) {
  code = errorCode(error);
}
if (code !== 1205) throw new Error(`the Standby pool should refuse with Blend's InvalidHf, got ${code}`);
await step('refused', 'STANDBY POOL: the same loan is refused by Blend (#1205, unhealthy position)',
  sendRefused(guardedPool, attacker, 'submit', attack(units(1)), attack(units(400_000))));
await step('honest', 'STANDBY POOL: 4,400 dUSD against the same collateral is fine; it is repaid at once',
  send(guardedPool, attacker, 'submit',
    submitArgs(me, [SUPPLY_COLLATERAL, bond, units(5_000)], [BORROW, usdc, units(4_400)],
      [5, usdc, units(4_500)], [3, bond, units(5_000)])));

await step('crash', 'The thin market now collapses: 0.95 tBOND sold',
  send(market, attacker, 'sell', { seller: me, asset_in: units(0.952) }));
const crashed = await read(standby, 'quote');
say(`Market price of tBOND: ${money(crashed.market_price)}`);
await step('auction', 'Ada’s loan is unhealthy: the keeper opens Blend’s liquidation auction',
  send(guardedPool, keeper, 'new_auction',
    { auction_type: 0, user: ada.publicKey(), bid: [usdc], lot: [bond], percent: 100 }));

say('Blend’s auction offers a little more collateral every ledger; waiting until the makers’ prices pay the debt');
const { block } = await read(guardedPool, 'get_auction', { auction_type: 0, user: ada.publicKey() });
while ((await server.getLatestLedger()).sequence <= block + 1) await new Promise((r) => setTimeout(r, 3000));
const settleArgs = { keeper: keeper.publicKey(), borrower: ada.publicKey(), percent: 100 };
let settlement;
for (let attempt = 0; !settlement; attempt++) {
  if (attempt > 240) throw new Error('the auction never became payable');
  try {
    settlement = await step('settle', 'The keeper settles: makers’ cash repays the pool in one transaction',
      send(standby, keeper, 'settle', settleArgs));
  } catch (error) {
    if (errorCode(error) !== 17) throw error; // AuctionTooDear
    await new Promise((r) => setTimeout(r, 5000));
  }
}
say(`Debt repaid ${money(settlement.cost)} dUSD, makers bought ${money(settlement.units)} tBOND, bounty ${money(settlement.bounty)}`);
await step('claim', 'Maker 1 collects its tBOND',
  send(standby, maker1, 'claim', { maker: maker1.publicKey() }));
await step('refill', 'Maker 3 locks 19,800 dUSD to replace the cash that was used',
  send(standby, maker3, 'commit', { maker: maker3.publicKey(), units: units(20_000), price: units(0.99) }));
await step('reopen', 'The pool, closed since the liquidation, opens again',
  send(standby, keeper, 'reopen'));

// Put the thin market back near 1 so that visitors of the web app start from a calm price.
const m = await read(market, 'market');
const goal = Math.sqrt(num(m.asset_reserve) * num(m.quote_reserve)) - num(m.quote_reserve);
if (goal > 0) await send(market, attacker, 'buy', { buyer: me, quote_in: units(goal) });

// Lend more to both pools, so that visitors can borrow from the one that was just drained.
await mint(lender, usdc, 10_000_000);
for (const pool of [plainPool, guardedPool]) {
  await send(pool, lender, 'submit', submitArgs(lender.publicKey(), [SUPPLY, usdc, units(5_000_000)]));
}

const lost = await read(plainPool, 'get_positions', { address: me });
await mkdir(new URL('deployments/', root), { recursive: true });
await writeFile(new URL(out, root), `${JSON.stringify({
  network: 'testnet', finished: new Date().toISOString(),
  contracts: { standby, market, bond, usdc, guardedPool, plainPool, factory, backstop, comet, blnd },
  wasm: { standby: standbyHash, market: marketHash, token: tokenHash, blendPool: BLEND.pool },
  accounts: { attacker: me, ada: ada.publicKey() },
  observed: {
    spikedMarket: num(spiked.market_price), spikedStandby: num(spiked.pool_price),
    crashedMarket: num(crashed.market_price), repaid: num(settlement.cost),
    bought: num(settlement.units), bounty: num(settlement.bounty),
  },
  steps,
}, null, 2)}\n`);
say(`Done. The plain pool is left with a bad loan of ${money(new Map(lost.liabilities).get(1))} dUSD. Saved ${out}`);

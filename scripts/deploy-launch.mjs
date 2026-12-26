// Puts the launch contract, which opens new pools, on testnet next to the demo's Blend deployment.
// Needed once, and again after `npm run demo` or a change to the contract.
//
//   npm run deploy:launch
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { BASE_FEE, Keypair, Operation, TransactionBuilder, contract, hash } from '@stellar/stellar-sdk';
import { NETWORK, ensureAccount, options, server } from '../lib/chain.mjs';

const root = new URL('../', import.meta.url);
const { contracts: c, wasm: code } = JSON.parse(await readFile(new URL('deployments/testnet.json', root)));
const deployer = Keypair.random();
await ensureAccount(deployer.publicKey());

const wasm = await readFile(new URL('wasm/launch.wasm', root));
const wasmHash = Buffer.from(hash(wasm));
const upload = new TransactionBuilder(await server.getAccount(deployer.publicKey()), { fee: BASE_FEE, networkPassphrase: NETWORK })
  .addOperation(Operation.uploadContractWasm({ wasm })).setTimeout(60).build();
const ready = await server.prepareTransaction(upload);
ready.sign(deployer);
const sent = await server.sendTransaction(ready);
const done = await server.pollTransaction(sent.hash, { attempts: 40 });
if (done.status !== 'SUCCESS') throw new Error(`could not install the contract: ${sent.hash}`);

const bytes = (hex) => Buffer.from(hex, 'hex');
const tx = await contract.Client.deploy({
  config: {
    standby: bytes(code.standby), token: bytes(code.token), market: bytes(code.market),
    factory: c.factory, backstop: c.backstop, comet: c.comet, blnd: c.blnd, quote: c.usdc,
  },
}, { ...options(deployer), wasmHash: wasmHash.toString('hex'), salt: randomBytes(32) });
const launch = (await tx.signAndSend()).result.options.contractId;
await writeFile(new URL('deployments/launch.json', root),
  `${JSON.stringify({ launch, wasm: wasmHash.toString('hex'), factory: c.factory }, null, 2)}\n`);
console.log(`Launch is ${launch}. Saved deployments/launch.json`);

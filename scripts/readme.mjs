// Writes the recorded run from deployments/testnet.json into the README.
import { readFile, writeFile } from 'node:fs/promises';
import { EXPLORER } from '../lib/chain.mjs';

const root = new URL('../', import.meta.url);
const d = JSON.parse(await readFile(new URL('deployments/testnet.json', root)));
const readme = await readFile(new URL('README.md', root), 'utf8');
const id = (c) => `[\`${c.slice(0, 6)}…${c.slice(-4)}\`](${EXPLORER}/contract/${c})`;
const lines = [
  '| Step | Transaction |',
  '|---|---|',
  ...d.steps.map((s) => `| ${s.text} | [${s.tx.slice(0, 8)}](${EXPLORER}/tx/${s.tx}) |`),
  '',
  `After the attacker's trade the market said one tBOND was worth ${d.observed.spikedMarket.toFixed(2)}; Standby said ${d.observed.spikedStandby}. ` +
  `In the liquidation, makers bought ${d.observed.bought.toFixed(2)} tBOND and repaid ${d.observed.repaid.toFixed(2)} dUSD while the market said ${d.observed.crashedMarket.toFixed(2)}.`,
  '',
  `Contracts: Standby ${id(d.contracts.standby)}, Standby pool ${id(d.contracts.guardedPool)}, plain pool ${id(d.contracts.plainPool)}, thin market ${id(d.contracts.market)}.`,
];
await writeFile(new URL('README.md', root),
  readme.replace(/(<!-- run:start -->)[\s\S]*(<!-- run:end -->)/, `$1\n${lines.join('\n')}\n$2`));

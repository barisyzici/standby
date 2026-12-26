// Which pool the app shows: the demo's, or one that somebody opened, from a link with ?pool=.
import deployment from '../deployments/testnet.json';
import launched from '../deployments/launch.json';
import { read } from '../lib/chain.mjs';

export class PlaceError extends Error {
  static visible = true; // the message is written for the visitor
}

export async function findPlace() {
  const { standby, market, bond, usdc, plainPool, guardedPool } = deployment.contracts;
  const wanted = new URLSearchParams(location.search).get('pool');
  if (!wanted || wanted === standby) {
    return { standby, market, bond, usdc, plainPool, guardedPool, demo: true, one: 'bond', many: 'bonds' };
  }
  // Only what our launch contract opened. A link could lead to any contract, and people lock cash here.
  const opened = /^C[A-Z2-7]{55}$/.test(wanted)
    ? await read(launched.launch, 'opened', { standby: wanted }) : null;
  if (!opened) {
    throw new PlaceError('This link does not lead to a pool that was opened here. Check it, and do not send money to it.');
  }
  const symbol = (await read(opened.asset, 'symbol')).slice(0, 12); // the token's author chose it
  return {
    standby: opened.standby, market: opened.reference, bond: opened.asset, usdc, guardedPool: opened.pool,
    demo: false, one: symbol, many: symbol,
  };
}

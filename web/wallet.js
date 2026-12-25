// The visitor's own wallet: Freighter, a browser extension. Optional; loaded only when used.
import { NETWORK, WalletError } from '../lib/chain.mjs';

const REMEMBER = 'standby-uses-freighter';
const api = () => import('@stellar/freighter-api').then((m) => m.default ?? m);

const DECLINED = -4;
function check(reply) {
  if (!reply.error) return reply;
  throw new WalletError(reply.error.code === DECLINED
    ? 'You did not approve it in Freighter, so nothing was sent.'
    : `Freighter said: ${reply.error.message}`);
}

/** Signs as `address` with Freighter. Has the shape `send` in chain.mjs expects. */
const signer = (address) => ({
  publicKey: () => address,
  async signTransaction(transaction) {
    const freighter = await api();
    const { networkPassphrase } = check(await freighter.getNetwork());
    if (networkPassphrase !== NETWORK) {
      throw new WalletError('Freighter is on another network. Switch it to Testnet and try again.');
    }
    const reply = check(await freighter.signTransaction(transaction, { networkPassphrase: NETWORK, address }));
    if (reply.signerAddress && reply.signerAddress !== address) {
      throw new WalletError('Freighter has switched accounts, so nothing was sent. Try again with this one.');
    }
    return reply;
  },
});

/** Ask for the visitor's address. Resolves to null when Freighter is not installed. */
export async function connect() {
  const freighter = await api();
  if (!(await freighter.isConnected()).isConnected) return null;
  const { address } = check(await freighter.requestAccess());
  if (!address) throw new WalletError('Freighter did not share an address. Unlock it and try again.');
  localStorage.setItem(REMEMBER, '1');
  return signer(address);
}

/** The wallet connected on an earlier visit, without asking anything. */
export async function reconnect() {
  if (!localStorage.getItem(REMEMBER)) return null;
  const { address } = await (await api()).getAddress();
  return address ? signer(address) : null;
}

export const disconnect = () => localStorage.removeItem(REMEMBER);

/** Call back with a new signer whenever the visitor picks another account. Returns a way to stop. */
export async function watch(onChange) {
  const { WatchWalletChanges } = await api();
  const watcher = new WatchWalletChanges(3000);
  watcher.watch(({ address }) => { if (watcher.isRunning && address) onChange(signer(address)); });
  return () => watcher.stop();
}

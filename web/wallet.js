// The visitor's own wallet: Varial, the browser extension that used to be Freighter. Optional; loaded only when used.
import { NETWORK, WalletError } from '../lib/chain.mjs';

const REMEMBER = 'standby-uses-varial';
const api = () => import('@stellar/varial-sdk').then((m) => m.default ?? m);

const DECLINED = -4;
function check(reply) {
  if (!reply.error) return reply;
  throw new WalletError(reply.error.code === DECLINED
    ? 'You did not approve it in Varial, so nothing was sent.'
    : `Varial said: ${reply.error.message}`);
}

/** Signs as `address` with Varial. Has the shape `send` in chain.mjs expects. */
const signer = (address) => ({
  publicKey: () => address,
  async signTransaction(transaction) {
    const varial = await api();
    const { networkPassphrase } = check(await varial.getNetwork());
    if (networkPassphrase !== NETWORK) {
      throw new WalletError('Varial is on another network. Switch it to Testnet and try again.');
    }
    const reply = check(await varial.signTransaction(transaction, { networkPassphrase: NETWORK, address }));
    if (reply.signerAddress && reply.signerAddress !== address) {
      throw new WalletError('Varial has switched accounts, so nothing was sent. Try again with this one.');
    }
    return reply;
  },
});

/** Ask for the visitor's address. Resolves to null when Varial is not installed. */
export async function connect() {
  const varial = await api();
  if (!(await varial.isConnected()).isConnected) return null;
  const { address } = check(await varial.requestAccess());
  if (!address) throw new WalletError('Varial did not share an address. Unlock it and try again.');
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

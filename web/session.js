// Shared by the app and the page that opens pools: who is acting, and running what they ask for.
import { Keypair } from '@stellar/stellar-sdk';
import deployment from '../deployments/testnet.json';
import { EXPLORER, WalletError, ensureAccount, errorCode, isUnreachable, send } from '../lib/chain.mjs';
import * as freighter from './wallet.js';

export const $ = (selector, root = document) => root.querySelector(selector);

export const fmt = (n, digits = 0) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const price = (n) => `$${fmt(n, n < 10 ? 3 : 2)}`;
export const minutes = (secs) =>
  (secs >= 86400 ? `${fmt(secs / 86400)} ${Math.round(secs / 86400) === 1 ? 'day' : 'days'}` : `${Math.max(1, Math.ceil(secs / 60))} min`);

/** Build an element; strings become text, never markup. */
export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attributes)) {
    if (k === 'onclick') node.addEventListener('click', v);
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}
export const outside = (path, text) =>
  el('a', { href: `${EXPLORER}/${path}`, target: '_blank', rel: 'noreferrer' }, text);
export const txLink = (hash, text = 'See the transaction') => outside(`tx/${hash}`, text);

// ---- Who is acting: a throwaway wallet kept in this browser, or the visitor's own ----

const STORE = 'standby-testnet-wallet';
let throwaway;
let own = null; // Freighter, once connected
function testWallet() {
  const saved = localStorage.getItem(STORE);
  throwaway ??= saved ? Keypair.fromSecret(saved) : null;
  return throwaway;
}
export const wallet = () => own ?? testWallet();
export const me = () => wallet()?.publicKey();

export async function fundedTestWallet() {
  if (!testWallet()) {
    const fresh = Keypair.random();
    await ensureAccount(fresh.publicKey());
    localStorage.setItem(STORE, fresh.secret());
    throwaway = fresh;
  }
  return throwaway;
}
export async function funded() {
  if (!own) return fundedTestWallet();
  const who = own; // the visitor may switch accounts while we wait
  await ensureAccount(who.publicKey());
  return who;
}
/** Demo money for `who`. Anyone may mint it, so the test wallet does and Freighter has one thing to approve. */
export const mint = async (who, token, amount) =>
  send(token, await fundedTestWallet(), 'mint', { to: who.publicKey(), amount });

// ---- Acting ----

export function show(node, kind, ...content) {
  node.className = `outcome ${kind}`;
  node.replaceChildren(...content);
}

let busy = false;
export const isBusy = () => busy;

/**
 * Makes the function that runs an action from a button: one at a time, with the outcome written
 * next to it. `reasons` explains contract errors, `after` runs before the buttons come back.
 */
export function createAct(root, { reasons, after, ready = () => {}, lost = 'check the figures here first.' }) {
  const explain = (error) => {
    if (error instanceof WalletError) return error.message;
    if (isUnreachable(error)) {
      return `The connection to testnet dropped, even after trying again. It may still have gone through: ${lost}`;
    }
    return reasons()[errorCode(error)] ?? 'Testnet did not accept that. Try again in a moment.';
  };
  return async function act(button, outcome, work) {
    if (busy) return;
    busy = true;
    const buttons = root.querySelectorAll('button:not([role="tab"])');
    for (const b of buttons) b.disabled = true;
    button.classList.add('busy');
    show(outcome, '', own ? 'Freighter will ask you to approve this.' : '');
    try {
      await work();
      if (own && outcome.textContent.startsWith('Freighter will')) show(outcome, '');
    } catch (error) {
      console.error(error);
      show(outcome, 'bad', explain(error));
    }
    await after(); // the buttons come back once the page shows what changed
    button.classList.remove('busy');
    for (const b of buttons) b.disabled = false;
    busy = false;
    ready();
  };
}

// ---- Connecting a wallet ----

/** Wire up the button that connects Freighter and the note that says who is acting. */
export function setUpWallet(button, note, changed) {
  let stopWatching;
  async function use(signer) {
    own = signer;
    button.textContent = own ? 'Disconnect' : 'Connect wallet';
    if (own) {
      const address = own.publicKey();
      note.replaceChildren('You are ', el('b', { title: address }, `${address.slice(0, 4)}…${address.slice(-4)}`),
        ' in Freighter. You approve every action there.');
      stopWatching ??= await freighter.watch((next) => {
        if (own && !busy && next.publicKey() !== me()) use(next);
      });
    } else {
      stopWatching?.();
      stopWatching = undefined;
      note.textContent = 'No wallet needed: you get a test wallet that approves by itself.';
    }
    await changed();
  }
  button.addEventListener('click', async () => {
    if (busy) return;
    if (own) {
      freighter.disconnect();
      await use(null);
      return;
    }
    button.disabled = true;
    try {
      const signer = await freighter.connect();
      if (signer) await use(signer);
      else {
        note.replaceChildren('Freighter is not in this browser. ',
          el('a', { href: 'https://www.freighter.app', target: '_blank', rel: 'noreferrer' }, 'Get it'),
          ', or go on with the test wallet.');
      }
    } catch (error) {
      note.textContent = error instanceof WalletError ? error.message : 'Could not reach Freighter. Try again.';
    }
    button.disabled = false;
  });
  use(null);
  freighter.reconnect().then((signer) => signer && use(signer)).catch(console.error);
}

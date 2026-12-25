// Shared by the scripts and the web app: talking to the contracts on testnet.
import { Address, Networks, contract, hash, rpc, xdr } from '@stellar/stellar-sdk';

export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const NETWORK = Networks.TESTNET;
export const EXPLORER = 'https://stellar.expert/explorer/testnet';
export const ONE = 10_000_000n;

export const server = steady(new rpc.Server(RPC_URL, { timeout: 20_000 }));

/** Something the visitor's wallet refused or got wrong. The message is written for them. */
export class WalletError extends Error {}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** JSON-RPC sets these codes aside for trouble inside the server, such as being too busy. */
const isServerTrouble = (error) => error?.code <= -32000 && error.code >= -32099;

/** True when a request got no usable answer: a dropped connection, a timeout, an overloaded server. */
export const isUnreachable = (error) => isServerTrouble(error)
  || (Boolean(error?.isAxiosError) && (!error.response || error.response.status === 429 || error.response.status >= 500));

/**
 * Make a server survive dropped requests. Asking again is safe for reads. It is also safe for a
 * signed transaction, which the network runs at most once; but if the first request did arrive, the
 * second is answered with a complaint, so then we look whether the transaction is already there.
 */
function steady(rpcServer) {
  const post = rpcServer.httpClient.post.bind(rpcServer.httpClient);
  rpcServer.httpClient.post = async (...args) => {
    for (let wait = 500; ; wait *= 2) {
      try {
        const response = await post(...args);
        const answered = response.data && !isServerTrouble(response.data.error); // it can also be empty
        if (answered || wait > 2000) return response;
      } catch (error) {
        if (!isUnreachable(error) || wait > 2000) throw error;
      }
      await pause(wait);
    }
  };
  // The SDK reports any failure here as "Account not found". Ask something else to tell them apart.
  const account = rpcServer.getAccountEntry.bind(rpcServer);
  rpcServer.getAccountEntry = (address) => account(address).catch(async (error) => {
    await rpcServer.getLatestLedger(); // throws what really happened if the server is unreachable
    throw error;
  });
  const submit = rpcServer.sendTransaction.bind(rpcServer);
  rpcServer.sendTransaction = async (transaction) => {
    for (let attempt = 1; ; attempt++) {
      const answer = await submit(transaction);
      if (answer.status === 'TRY_AGAIN_LATER' && attempt < 4) {
        await pause(2000);
        continue;
      }
      const arrived = answer.status === 'DUPLICATE'
        || (answer.status === 'ERROR' && (await rpcServer.getTransaction(answer.hash)).status !== 'NOT_FOUND');
      return arrived ? { ...answer, status: 'PENDING' } : answer;
    }
  };
  return rpcServer;
}

/** Make sure an account exists and can pay fees. Friendbot gives away testnet XLM. */
export async function ensureAccount(address) {
  const exists = () => server.getAccount(address).then(() => true, (error) => {
    if (isUnreachable(error)) throw error;
    return false;
  });
  if (await exists()) return;
  try {
    await server.fundAddress(address);
  } catch (error) {
    // It may have worked although the answer was lost.
    if (!(await exists())) throw error;
  }
}

/** Whole units to 7-decimal integers. */
export const units = (n) => BigInt(Math.round(n * 1e7));
/** 7-decimal integers to a JS number, for display. */
export const num = (i) => Number(i) / 1e7;

/** Client options for reading, or for signing with a keypair or a wallet (`signTransaction`) when given. */
export function options(signer) {
  const base = { rpcUrl: RPC_URL, networkPassphrase: NETWORK, server };
  if (!signer) return base;
  const signing = signer.signTransaction
    ? { signTransaction: signer.signTransaction }
    : contract.basicNodeSigner(signer, NETWORK);
  return { ...base, publicKey: signer.publicKey(), ...signing };
}

const specs = new Map();

/** A client for a deployed contract. Its interface is read from the chain once per contract. */
export async function client(contractId, signer) {
  if (!specs.has(contractId)) {
    const spec = contract.Client.from({ ...options(), contractId }).then((c) => c.spec);
    specs.set(contractId, spec);
    spec.catch(() => specs.delete(contractId)); // so that the next call asks again
  }
  return new contract.Client(await specs.get(contractId), { ...options(signer), contractId });
}

export async function read(contractId, method, args = {}) {
  const c = await client(contractId);
  return unwrap((await c[method](args)).result);
}

/**
 * Sign and send a call. Returns its result and transaction hash.
 *
 * A call is simulated on one ledger and runs on a later one. If the state changed in between, say
 * because a maker's notice ran out, it can need an entry the simulation did not declare, and the
 * network rejects it. That changes nothing, so it is simulated and sent once more.
 */
export async function send(contractId, signer, method, args = {}) {
  const c = await client(contractId, signer);
  const timeoutInSeconds = signer.signTransaction ? 240 : 60; // a person needs time to approve
  for (let attempt = 1; ; attempt++) {
    const tx = await c[method](args, { timeoutInSeconds });
    const sent = await tx.signAndSend({ force: true });
    if (sent.getTransactionResponse?.status !== 'FAILED') {
      return { result: unwrap(sent.result), hash: txHash(sent) };
    }
    if (attempt === 2) throw new Error(`${method} failed on chain: ${txHash(sent)}`);
  }
}

export const txHash = (sent) => sent.sendTransactionResponse.hash;

/** SDK results are plain values, or Ok/Err wrappers for functions that return a Result. */
export const unwrap = (r) => (r && typeof r.unwrap === 'function' ? r.unwrap() : r);

/** The contract error number behind a failed call, or null. */
export function errorCode(error) {
  const m = /Error\(Contract, #(\d+)\)/.exec(String(error?.message ?? error));
  return m ? Number(m[1]) : null;
}

export const stellar = (address) => ({ tag: 'Stellar', values: [address] });

/** The address a contract will get when `deployer` creates it with `salt`. */
export function contractAddress(deployer, salt) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(new TextEncoder().encode(NETWORK)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(deployer).toScAddress(),
          salt,
        }),
      ),
    }),
  );
  return Address.contract(hash(preimage.toXDR())).toString();
}

// Blend request types.
export const SUPPLY = 0;
export const SUPPLY_COLLATERAL = 2;
export const BORROW = 4;

/** Arguments for Blend's `submit` with `who` acting for itself. */
export const submitArgs = (who, ...requests) => ({
  from: who,
  spender: who,
  to: who,
  requests: requests.map(([request_type, address, amount]) => ({ request_type, address, amount })),
});

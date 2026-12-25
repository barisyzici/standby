// Shared by the scripts and the web app: talking to the contracts on testnet.
import { Address, Networks, contract, hash, rpc, xdr } from '@stellar/stellar-sdk';

export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const NETWORK = Networks.TESTNET;
export const EXPLORER = 'https://stellar.expert/explorer/testnet';
export const ONE = 10_000_000n;

export const server = new rpc.Server(RPC_URL);

/** Whole units to 7-decimal integers. */
export const units = (n) => BigInt(Math.round(n * 1e7));
/** 7-decimal integers to a JS number, for display. */
export const num = (i) => Number(i) / 1e7;

/** Client options for reading, or for signing with `keypair` when given. */
export function options(keypair) {
  const base = { rpcUrl: RPC_URL, networkPassphrase: NETWORK };
  if (!keypair) return base;
  return { ...base, publicKey: keypair.publicKey(), ...contract.basicNodeSigner(keypair, NETWORK) };
}

const specs = new Map();

/** A client for a deployed contract. Its interface is read from the chain once per contract. */
export async function client(contractId, keypair) {
  if (!specs.has(contractId)) {
    specs.set(contractId, contract.Client.from({ ...options(), contractId }).then((c) => c.spec));
  }
  return new contract.Client(await specs.get(contractId), { ...options(keypair), contractId });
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
export async function send(contractId, keypair, method, args = {}) {
  const c = await client(contractId, keypair);
  for (let attempt = 1; ; attempt++) {
    const tx = await c[method](args, { timeoutInSeconds: 60 });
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

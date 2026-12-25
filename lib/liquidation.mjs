// Shared by the keeper and the web app: finding failed loans and how far an auction is.
import { scValToNative } from '@stellar/stellar-sdk';
import { errorCode, read, send, server } from './chain.mjs';

/** Blend's auction for a borrower, or null. */
export async function auctionOf(pool, borrower) {
  try {
    return await read(pool, 'get_auction', { auction_type: 0, user: borrower });
  } catch (error) {
    if (/Error\(/.test(String(error?.message ?? error))) return null; // the pool has none and says so
    throw error;
  }
}

/** All events of `contractIds` since a ledger, oldest first, with topics and value decoded. */
export async function* events(contractIds, startLedger) {
  let cursor;
  for (;;) {
    const page = await server.getEvents({
      ...(cursor ? { cursor } : { startLedger }),
      filters: [{ type: 'contract', contractIds }],
      limit: 1000,
    });
    for (const e of page.events) {
      yield { topics: e.topic.map(scValToNative), value: scValToNative(e.value), tx: e.txHash, ledger: e.ledger };
    }
    // The server looks through a stretch of ledgers at a time, so an empty page is not the end.
    const seen = page.cursor ? Number(BigInt(page.cursor.split('-')[0]) >> 32n) : Infinity;
    if (seen >= page.latestLedger || page.cursor === cursor) return;
    cursor = page.cursor;
  }
}

const [HEALTHY, TOO_LARGE, TOO_SMALL] = [1211, 1213, 1214];

/**
 * Open an auction for as much of a loan as Blend allows. Returns the transaction, or null when the
 * loan is healthy. Each try is only simulated until one fits.
 */
export async function openAuction(pool, signer, borrower) {
  const [positions, reserves] = await Promise.all([
    read(pool, 'get_positions', { address: borrower }), read(pool, 'get_reserve_list')]);
  const assets = (side) => [...positions[side]].map(([index]) => reserves[index]);
  const [bid, lot] = [assets('liabilities'), assets('collateral')];
  if (!bid.length || !lot.length) return null;
  let [low, high, percent] = [1, 100, 100];
  while (low <= high) {
    try {
      return await send(pool, signer, 'new_auction', { auction_type: 0, user: borrower, bid, lot, percent });
    } catch (error) {
      const code = errorCode(error);
      if (code === HEALTHY) return null;
      if (code === TOO_LARGE) high = percent - 1;
      else if (code === TOO_SMALL) low = percent + 1;
      else throw error;
      percent = Math.floor((low + high) / 2);
    }
  }
  return null;
}

/** Collateral that bound makers buy to pay `cash`, in the order the contract calls on them. */
export function unitsFor(book, cash, now, notice) {
  const leaving = book.filter((c) => c.notice_at > 0n && now < Number(c.notice_at) + notice)
    .sort((a, b) => Number(a.notice_at - b.notice_at));
  let units = 0;
  for (const c of [...leaving, ...book.filter((x) => x.notice_at === 0n)]) {
    const paid = Math.min(cash, Number(c.cash));
    units += (paid / Number(c.price)) * 1e7;
    cash -= paid;
    if (cash <= 0) return units;
  }
  return Infinity;
}

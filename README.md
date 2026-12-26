# Standby

**Buyers a lending pool can count on.** Makers lock cash and promise to buy a [Blend](https://www.blend.capital/) pool's collateral at a price they choose. They are paid to wait and cannot leave without notice. The pool never lends against more than they are bound to pay.

On 22 February 2026 the YieldBlox pool on Stellar [lost about $10M](https://rekt.news/yieldblox-rekt). The only market maker for its collateral had pulled out, and one small trade then moved the price from about $1 to $106. Better price feeds treat the symptom. The cause was that nobody was obliged to buy.

![Standby](docs/home.jpg)

**Who it is for:** teams opening Blend pools for thinly traded assets such as tokenized bonds, and issuers who want their asset accepted as collateral. They pay the fee. Market makers and holders who would buy the asset anyway earn it.

## How to run

**[Open the live app](https://barisyzici.github.io/standby/)**. It runs on Stellar testnet and makes its own test wallet, so there is nothing to install. To sign with your own, connect [Varial](https://varialwallet.com) (formerly Freighter) set to Testnet.

![The app: the same loan, lent by one pool and refused by the other](docs/app.jpg)

```sh
git clone https://github.com/barisyzici/standby && cd standby
npm install
npm run dev       # the web app: attack both pools, let a loan fail and be a buyer
npm run verify    # checks the claims below on chain; sends nothing; about 15 seconds
```

You need Node.js 22.12 or newer. No keys, wallet or environment variables.

**In the app** you can fake the price and ask both pools for the same loan; take a loan of your own, crash the market and watch the buyers repay it, which takes about five minutes; or be a buyer: see what a promise earns and the most it can cost, lock cash, and leave again.

**[Open your own pool](https://barisyzici.github.io/standby/launch.html)** for a new demo token: choose the limits, sign once, and get a link where buyers can lock cash behind it. By hand this takes about twenty transactions. [`contracts/launch`](contracts/launch/src/lib.rs) does it in one, so a pool is never left half made, and it keeps no rights over the pool. The app shows only pools that this contract opened, so a link cannot send buyers to some other contract.

`npm run keeper` starts the liquidation robot. It finds every loan of the pool from the ledger, opens an auction when one fails, settles it with the makers' cash as soon as that pays the debt, and keeps the bounty. Anyone can run one, and nobody has to be trusted to: the contract sets the prices. It makes its own testnet wallet in `.secrets/`. `STANDBY=C… npm run keeper` watches a pool that somebody opened.

`npm run demo` deploys everything again and repeats the whole story on testnet in about 10 minutes. `npm test` runs the contract tests (needs Rust; the first build takes a few minutes, the tests a few seconds).

## What happened on testnet

Two Blend v2 pools run Blend's own code with the same limits. Only the price source differs.

<!-- run:start -->
| Step | Transaction |
|---|---|
| The pool operator funds the makers’ commitment fees with 1,000 dUSD | [eea30fac](https://stellar.expert/explorer/testnet/tx/eea30facb95ae3eef49f4b38c72b40ef1428541adb165f04b2b059a9cfcec85b) |
| Maker 1 locks 59,400 dUSD: will buy 60,000 tBOND at 0.99 | [9adbe508](https://stellar.expert/explorer/testnet/tx/9adbe508a74fc05b86e1f1add318c4939dbdbc1024160dbb8b7b86bff3c20319) |
| Maker 2 locks 38,800 dUSD: will buy 40,000 tBOND at 0.97 | [ac003280](https://stellar.expert/explorer/testnet/tx/ac00328093801801f6756e4feebc851113f8ec61de2d0b1fdbae89c96caa2d38) |
| Standby becomes the pool’s admin: its limits can no longer be changed | [0766f6f2](https://stellar.expert/explorer/testnet/tx/0766f6f2d760d68f21163b27e285a6ad3d0e48bd724b244d106b4669ee183553) |
| Ada borrows 5,000 dUSD against 20,000 tBOND from the Standby pool | [4a732e31](https://stellar.expert/explorer/testnet/tx/4a732e3145b68ff58087bc104d66f7a56ca1e2c3cacc92d7db926bcec974755d) |
| The market’s only maker withdraws 99.99% of its liquidity | [e6aaf0c7](https://stellar.expert/explorer/testnet/tx/e6aaf0c7a6b77d73fc3d5586ac04546abe528ba7ed8e8f65ae128d3085ad3aa9) |
| The attacker buys tBOND for 4.65 dUSD | [26dfd131](https://stellar.expert/explorer/testnet/tx/26dfd131d30132ebe3ec6965b2fe1bc236dcb35de4361076b261c5b8312e636f) |
| PLAIN POOL: 400,000 dUSD borrowed against 5,000 tBOND worth about 5,000 | [4b0d9e1d](https://stellar.expert/explorer/testnet/tx/4b0d9e1d48c689c5be7858ec6e6826905e4132de1349665a54da7f537837e825) |
| STANDBY POOL: the same loan is refused by Blend (#1205, unhealthy position) | [0ec6ef71](https://stellar.expert/explorer/testnet/tx/0ec6ef7123a7024582c21732fb9cf490f115a3f1a694545da0027934c871284f) |
| STANDBY POOL: 4,400 dUSD against the same collateral is fine; it is repaid at once | [c37c2dfc](https://stellar.expert/explorer/testnet/tx/c37c2dfc751ba35a241e46e73de319df5177e9a9021d1ad989e7bb28520d4ab7) |
| The thin market now collapses: 0.95 tBOND sold | [33dbaf87](https://stellar.expert/explorer/testnet/tx/33dbaf870e9190e8062333b62da1723edb176efb7a6df782ad2fe49757c053df) |
| Ada’s loan is unhealthy: the keeper opens Blend’s liquidation auction | [a7ab02b5](https://stellar.expert/explorer/testnet/tx/a7ab02b5e843871d2696376cb52a775a9263fdf5059c2d3809cb24c6745c6d9f) |
| The keeper settles: makers’ cash repays the pool in one transaction | [c654b93c](https://stellar.expert/explorer/testnet/tx/c654b93cfee8c91a5889374889ad406498060eb2887769625383efd6292e16f2) |
| Maker 1 collects its tBOND | [5b42ed6d](https://stellar.expert/explorer/testnet/tx/5b42ed6de60146767f63a7b0e7c475d17e392741125716055b824147e5c36162) |
| Maker 3 locks 19,800 dUSD to replace the cash that was used | [6acb0c65](https://stellar.expert/explorer/testnet/tx/6acb0c656c730ee3ea6e883e99dacc7cc93d1a52dfca518eb65268a8f647702f) |
| The pool, closed since the liquidation, opens again | [cb2dbd21](https://stellar.expert/explorer/testnet/tx/cb2dbd2157b00511dc6577331d44b2cc242ce6a189c6ce37b29efc8a8d3d3fd7) |

After the attacker's trade the market said one tBOND was worth 106.09; Standby said 0.982. In the liquidation, makers bought 5075.76 tBOND and repaid 5000.00 dUSD while the market said 0.25.

Contracts: Standby [`CBXAA3…OCMG`](https://stellar.expert/explorer/testnet/contract/CBXAA3FEJGWUHHE66643DAFR7X6HX4LABDOFFONQHUABB536RBL3OCMG), Standby pool [`CC4OM2…N4G3`](https://stellar.expert/explorer/testnet/contract/CC4OM2HTE55HOMG7EGX7OOTPG3SKBYPMURQXAY2IY2CZ432K4GEWN4G3), plain pool [`CBBNYS…L4AO`](https://stellar.expert/explorer/testnet/contract/CBBNYSE65FHCSPS7UPN3MZTEYYMMKFEYTQ5WUUJ2OI3QP44GGQPSL4AO), thin market [`CB5WPJ…DFFF`](https://stellar.expert/explorer/testnet/contract/CB5WPJYIXLFUXLZOMNEYR5UVXXYGGSSXZJQSBF6RPYVXX76EZO6VDFFF).
<!-- run:end -->

## How it works

1. **Commit.** A maker promises to buy up to N units at price P and locks N × P in stablecoin. Buyers' terms are fixed at deployment: lowest price, notice period, fee.
2. **Price.** Blend reads Standby as its oracle ([SEP-40](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0040.md)). The answer is the lower of the market price and the average the makers would pay for *all* the collateral the pool may hold. Units without a buyer count as zero. Pumping the market changes nothing.
3. **Notice.** A maker who wants out stays bound for the whole notice period. Its weight in the price fades over the first three quarters, so borrowers see no cliff. During the last quarter it no longer counts but must still pay, which leaves liquidators time to act.
4. **Settle.** When a loan fails, anyone can call `settle`. In one transaction Standby fills Blend's liquidation auction, repays the debt with makers' cash, gives the makers the collateral they bought at their own prices, pays the caller a bounty of 0.5%, and sets the rest of the collateral aside for the borrower. Blend lets off part of the debt when an auction gets old; the leftover collateral makes up for that first, so a borrower gains nothing by waiting.
5. **Close and reopen.** Cash that was used is no longer there to back new loans, so unless the remaining makers still cover the whole pool, it closes to deposits and borrowing until others step in. Makers can add to a standing promise by any amount. Repaying and withdrawing keep working, except for a loan already in liquidation.

Makers' cash can be spent only through a liquidation in the pool it protects. Nobody can sell into it directly.

Blend is not modified, and the pool code here is the one in use: Blend's v2.1 factory on mainnet ([`CACUXR…63AL`](https://stellar.expert/explorer/public/contract/CACUXRNBUFV7BFPKUDLVJFQI6H7EHHNSJPOFJSCWJCYUUYMORM6C63AL)) opens pools from the same file, byte for byte. `npm run verify` checks that. A pool picks its oracle when it is created, so this is for **new** pools. The pool's admin rights go to Standby, which can only close and reopen it: no one can raise its limits later.

### What the tests hold it to

`contracts/standby/src/test.rs` runs against Blend's own Wasm (pool, factory, backstop, Comet), not a mock. Besides the cases, random histories of makers, borrowers, notices and market moves check that:

- the pool never values its collateral above the cash bound to buy it;
- the contract can always pay everyone it owes;
- a loan liquidated within a quarter of the notice period of turning unhealthy can always be settled in full;
- the borrower gets no collateral back before the whole debt is paid, however old the auction is.

These histories found three design errors before the first deployment: makers could walk off during an auction, a price of "none" stopped Blend from liquidating at all, and collateral deposited after a liquidation could borrow against cash that already backed another loan. The current version passed 400 histories with 1,333 liquidated loans.

Using it on testnet found a fourth: a call simulated before any fee had accrued did not declare the entry it needed once one had, so the network rejected it. `calls_touch_the_same_entries_whether_or_not_fees_accrued` covers this.

Then we attacked our own contract and found three more, all fixed and each with a test:

| Attack | What it did | Test |
|---|---|---|
| Put up a speck of stablecoin next to the bonds | Every settlement of that loan failed, so makers' cash could not reach it | `stablecoin_collateral_cannot_block_a_settlement` |
| Let the auction run about 33 minutes, then settle your own loan | The borrower paid 1,000 of 40,000 and got 98% of the collateral back; the backstop kept the debt | `a_borrower_gains_nothing_by_waiting_out_the_auction` |
| Have a one dollar loan liquidated | The whole pool closed until someone promised to buy 6,250 more bonds | `a_tiny_liquidation_does_not_close_a_covered_pool` |

This was our own review, not an independent audit.

## What is not done

- **Not audited.** Testnet only.
- **Opening a pool with a real token** needs a price feed that knows both the token and the stablecoin. `launch` has `open` for that and tests cover it, but the page offers only demo tokens, because our demo stablecoin is in no public feed. The stablecoin and Blend's backstop deposit are minted for the demo; with real money the operator brings them.
- **Someone must run a keeper.** The bounty pays for it, but if nobody does, a failed loan waits. We do not host one for the demo pool.
- **Fees stop when the pot is empty.** The operator fills it in advance, and nothing forces a refill. The app shows how long it lasts.
- **Demand is unproven.** We have not yet asked market makers whether 4% a year is enough to lock cash. Locked cash is idle; letting it earn interest while it waits is the obvious next step.
- **Makers take the risk.** If the asset is truly worth less, or the market is pumped while it is, makers still pay the price they promised. That is what they are paid for. They should promise only a price at which they would hold the asset. A borrower who sees the market below that price can let its own loan be liquidated on purpose to sell to them.
- **A false low price** can still cause unfair liquidations. Standby caps the price from above only. The makers do then pay their promised price, not the false one, and the borrower gets the rest back.
- **A liquidation can lower the price for other loans** when makers promised different prices, because the best promises are used first. It never falls below the lowest promise in use, so `min_price` bounds it (`a_liquidation_lowers_the_price_no_further_than_the_lowest_promise`).
- **A pool covered to the last unit still closes** after any liquidation. Operators should attract more promises than the pool needs.
- **One asset, one stablecoin, one pool** per Standby contract, with at most 24 commitments.
- **Issuer-gated assets** work only if the issuer allows the Standby contract to hold them.
- **The operator is trusted until the handover.** Before `bind_pool` it could queue a reserve for a third asset, which Blend does not let Standby see. It would be visible on the ledger.

**Demo parts, not real:** the tokens (anyone can mint them), the thin market (`contracts/demo-market`, whose price moves only through real trades) and our own deployment of Blend's backstop, because its shared testnet one needs a large BLND deposit. Ours holds the first version of the Comet liquidity pool that backs it; v2.1 on mainnet has a newer one. Standby never calls it. The notice period is 20 minutes so that you can try leaving.

## Layout

| Path | What |
|---|---|
| [`contracts/standby`](contracts/standby/src/lib.rs) | The contract. The arithmetic is in [`book.rs`](contracts/standby/src/book.rs) |
| [`contracts/launch`](contracts/launch/src/lib.rs) | Opens a pool with Standby in one transaction |
| [`contracts/demo-market`](contracts/demo-market/src/lib.rs), [`demo-token`](contracts/demo-token/src/lib.rs) | Demo only |
| [`scripts/demo.mjs`](scripts/demo.mjs), [`verify.mjs`](scripts/verify.mjs) | The recorded run and its checker |
| [`scripts/keeper.mjs`](scripts/keeper.mjs), [`lib/liquidation.mjs`](lib/liquidation.mjs) | The liquidation robot, and what it shares with the app |
| [`web`](web/app.js) | The web app: [`main.js`](web/main.js) is the introduction, [`app.js`](web/app.js) the live app, [`loan.js`](web/loan.js) the failing loan, [`outlook.mjs`](lib/outlook.mjs) the buyer's calculator, [`launch.js`](web/launch.js) the page that opens pools, [`wallet.js`](web/wallet.js) the optional Varial connection, [`scene.js`](web/scene.js) the WebGL picture behind both |
| [`deployments/testnet.json`](deployments/testnet.json) | Contract ids and transaction hashes |
| [`vendor/blend`](vendor/blend/README.md) | Blend's Wasm, unmodified |

Built with soroban-sdk 30 and Stellar CLI 30.1. Rebuild the contracts with `npm run build:contracts`.

MIT licensed. Blend's files keep [their own licence](vendor/blend/LICENSE).

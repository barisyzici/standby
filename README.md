# Standby

**Buyers a lending pool can count on.** Makers lock cash and promise to buy a [Blend](https://www.blend.capital/) pool's collateral at a price they choose. They are paid to wait and cannot leave without notice. The pool never lends against more than they are bound to pay.

On 22 February 2026 the YieldBlox pool on Stellar [lost about $10M](https://rekt.news/yieldblox-rekt). The only market maker for its collateral had pulled out, and one small trade then moved the price from about $1 to $106. Better price feeds treat the symptom. The cause was that nobody was obliged to buy.

![Standby](docs/home.jpg)

**Who it is for:** teams opening Blend pools for thinly traded assets such as tokenized bonds, and issuers who want their asset accepted as collateral. They pay the fee. Market makers and holders who would buy the asset anyway earn it.

## See it

**[Open the live app](https://barisyzici.github.io/standby/)**. It runs on Stellar testnet and makes its own test wallet, so there is nothing to install. To sign with your own, connect [Freighter](https://www.freighter.app) set to Testnet.

![The app: the same loan, lent by one pool and refused by the other](docs/app.jpg)

```sh
git clone https://github.com/barisyzici/standby && cd standby
npm install
npm run dev       # the web app: attack both pools and be a buyer, with a throwaway testnet wallet or Freighter
npm run verify    # checks every claim below against testnet; sends nothing; about 15 seconds
```

You need Node.js 22.12 or newer. No keys, wallet or environment variables.

`npm run demo` deploys everything again and repeats the whole story on testnet in about 10 minutes. `npm test` runs the contract tests (needs Rust; the first build takes a few minutes, the tests a few seconds).

## What happened on testnet

Two Blend v2 pools run Blend's own code with the same limits. Only the price source differs.

<!-- run:start -->
| Step | Transaction |
|---|---|
| The pool operator funds the makers’ commitment fees with 1,000 dUSD | [f5b566f0](https://stellar.expert/explorer/testnet/tx/f5b566f031ffebed2e90e15a326e9d7322419abe96dcad1b78dd38435df10a19) |
| Maker 1 locks 59,400 dUSD: will buy 60,000 tBOND at 0.99 | [051e9ec0](https://stellar.expert/explorer/testnet/tx/051e9ec0a519d9af0d116883e376750cccca41f72c1f0ba955d355c19adaa899) |
| Maker 2 locks 38,800 dUSD: will buy 40,000 tBOND at 0.97 | [dfb45eda](https://stellar.expert/explorer/testnet/tx/dfb45eda98cd53207761cbded75cbe7f72ea70d1be1c49d81efa30ee34b06907) |
| Standby becomes the pool’s admin: its limits can no longer be changed | [9583cbd3](https://stellar.expert/explorer/testnet/tx/9583cbd320f4944c4dfee54139ed26c10a35d0ae282cc7b12b84d303494b8e56) |
| Ada borrows 5,000 dUSD against 20,000 tBOND from the Standby pool | [cc97554a](https://stellar.expert/explorer/testnet/tx/cc97554a698e8d39837ac693fffa1fe6ded0f82a4fa40884953ebf1807493784) |
| The market’s only maker withdraws 99.99% of its liquidity | [23bd244a](https://stellar.expert/explorer/testnet/tx/23bd244a59f4eadf92130fb403779131aa3ce7c215ebcff2118b54f769f2253a) |
| The attacker buys tBOND for 4.65 dUSD | [f6d79ac0](https://stellar.expert/explorer/testnet/tx/f6d79ac069cf44ea2b24651345c373f1432b4e7761f9c45d7effeccbf4c754b4) |
| PLAIN POOL: 400,000 dUSD borrowed against 5,000 tBOND worth about 5,000 | [67886495](https://stellar.expert/explorer/testnet/tx/678864953b6e61f7a73251776d623b792323a8a6f19d2ea105deec2b0e2b15ca) |
| STANDBY POOL: the same loan is refused by Blend (#1205, unhealthy position) | [816aa3a0](https://stellar.expert/explorer/testnet/tx/816aa3a0cf0031c9d1d72c666b903b671909aded1a23857292f8742f0ff6a4be) |
| STANDBY POOL: 4,400 dUSD against the same collateral is fine; it is repaid at once | [6d84646b](https://stellar.expert/explorer/testnet/tx/6d84646bcbf7dba3046bd60bc00f52c55c29ef0ecd786a712523aae0329aa073) |
| The thin market now collapses: 0.95 tBOND sold | [5ede90c9](https://stellar.expert/explorer/testnet/tx/5ede90c9ce2681807d27f749e1b40a760f69606ed85c237c59b2b621e1348c3a) |
| Ada’s loan is unhealthy: the keeper opens Blend’s liquidation auction | [202f229f](https://stellar.expert/explorer/testnet/tx/202f229f41055ad37515cfd06718fc1866acb1bb43dd77a7897d216c36ee04a0) |
| The keeper settles: makers’ cash repays the pool in one transaction | [a8f117d6](https://stellar.expert/explorer/testnet/tx/a8f117d640755b34daa0bcdef7f6ff5327dc43b1e6ef66f57777d25b45f2b7ab) |
| Maker 1 collects its tBOND | [15133bb9](https://stellar.expert/explorer/testnet/tx/15133bb9d31b5a8a25b47bcd39a78442c74bcd4f584dba3eee7d7488bf146f70) |
| Maker 3 locks 19,800 dUSD to replace the cash that was used | [794e3952](https://stellar.expert/explorer/testnet/tx/794e395216395e4370adce983e7a1e727f395b0771dd982841d468ccc490a3a9) |
| The pool, closed since the liquidation, opens again | [8c131a69](https://stellar.expert/explorer/testnet/tx/8c131a69582494801f4d8a11e8dabc6881c1614d5c0c2cb12bae6784b241265b) |

After the attacker's trade the market said one tBOND was worth 106.09; Standby said 0.982. In the liquidation, makers bought 5075.76 tBOND and repaid 5000.00 dUSD while the market said 0.25.

Contracts: Standby [`CC3NC7…H2ZH`](https://stellar.expert/explorer/testnet/contract/CC3NC7JZVQKZ6WWDENEKCCJBLOCQDPXHX3PXODVGNKL7MULODAJZH2ZH), Standby pool [`CCCC46…LQ6J`](https://stellar.expert/explorer/testnet/contract/CCCC46YENSUBZO42NGBZCJULL5I4DAEZW3BF2IMIAGBMCAKM5KPWLQ6J), plain pool [`CANGQP…XQ2H`](https://stellar.expert/explorer/testnet/contract/CANGQPGVQ6VEYBG4GLLYGAYPYKGTYYOJAG6M2R2UBO7HVUKDMOQHXQ2H), thin market [`CAS7XQ…XVEV`](https://stellar.expert/explorer/testnet/contract/CAS7XQM2W7RXF3GBNQNIHLBZRCHBEQ7V2Q77MXWBABZXCZTKKTPOXVEV).
<!-- run:end -->

## How it works

1. **Commit.** A maker promises to buy up to N units at price P and locks N × P in stablecoin. Buyers' terms are fixed at deployment: lowest price, notice period, fee.
2. **Price.** Blend reads Standby as its oracle ([SEP-40](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0040.md)). The answer is the lower of the market price and the average the makers would pay for *all* the collateral the pool may hold. Units without a buyer count as zero. Pumping the market changes nothing.
3. **Notice.** A maker who wants out stays bound for the whole notice period. Its weight in the price fades over the first three quarters, so borrowers see no cliff. During the last quarter it no longer counts but must still pay, which leaves liquidators time to act.
4. **Settle.** When a loan fails, anyone can call `settle`. In one transaction Standby fills Blend's liquidation auction, repays the debt with makers' cash, gives the makers the collateral they bought at their own prices, pays the caller a bounty of 0.5%, and sets the rest of the collateral aside for the borrower.
5. **Close and reopen.** Cash that was used is no longer there to back new loans, so the pool closes to deposits and borrowing until other makers replace it. Repaying and withdrawing always work.

Makers' cash can be spent only through a liquidation in the pool it protects. Nobody can use it up beforehand by selling into it.

Blend is not modified. A pool picks its oracle when it is created, so this is for **new** pools. The pool's admin rights go to Standby, which can only close and reopen it: no one can raise its limits later.

### What the tests hold it to

`contracts/standby/src/test.rs` runs against Blend's own Wasm (pool, factory, backstop, Comet), not a mock. Besides the cases, random histories of makers, borrowers, notices and market moves check that:

- the pool never values its collateral above the cash bound to buy it;
- the contract can always pay everyone it owes;
- a loan liquidated within a quarter of the notice period of turning unhealthy can always be settled in full.

These histories found three design errors before the first deployment: makers could walk off during an auction, a price of "none" stopped Blend from liquidating at all, and collateral deposited after a liquidation could borrow against cash that already backed another loan. The current version passed 300 histories with 1,024 liquidated loans.

Using it on testnet found a fourth: a call simulated before any fee had accrued did not declare the entry it needed once one had, so the network rejected it. `calls_touch_the_same_entries_whether_or_not_fees_accrued` covers this.

## What is not done

- **Not audited.** Testnet only.
- **Demand is unproven.** We have not yet asked market makers whether 4% a year is enough to lock cash. Locked cash is idle; letting it earn interest while it waits is the obvious next step.
- **Makers take the risk.** If the asset is truly worth less, or the market is pumped while it is, makers still pay the price they promised. That is what they are paid for. They should promise only a price at which they would hold the asset.
- **A false low price** can still cause unfair liquidations. Standby caps the price from above only. The makers do then pay their promised price, not the false one, and the borrower gets the rest back.
- **One asset, one stablecoin, one pool** per Standby contract, with at most 24 commitments.
- **Issuer-gated assets** work only if the issuer allows the Standby contract to hold them.
- **The operator is trusted until the handover.** Before `bind_pool` it could queue a reserve for a third asset, which Blend does not let Standby see. It would be visible on the ledger.

**Demo parts, not real:** the tokens (anyone can mint them), the thin market (`contracts/demo-market`, whose price moves only through real trades) and our own deployment of Blend's backstop, because its shared testnet one needs a large BLND deposit. The notice period is 20 minutes so that you can try leaving.

## Layout

| Path | What |
|---|---|
| [`contracts/standby`](contracts/standby/src/lib.rs) | The contract. The arithmetic is in [`book.rs`](contracts/standby/src/book.rs) |
| [`contracts/demo-market`](contracts/demo-market/src/lib.rs), [`demo-token`](contracts/demo-token/src/lib.rs) | Demo only |
| [`scripts/demo.mjs`](scripts/demo.mjs), [`verify.mjs`](scripts/verify.mjs) | The recorded run and its checker |
| [`web`](web/app.js) | The web app: [`main.js`](web/main.js) is the introduction, [`app.js`](web/app.js) the live app, [`wallet.js`](web/wallet.js) the optional Freighter connection, [`scene.js`](web/scene.js) the WebGL picture behind both |
| [`deployments/testnet.json`](deployments/testnet.json) | Contract ids and transaction hashes |
| [`vendor/blend`](vendor/blend/README.md) | Blend's Wasm, unmodified |

Built with soroban-sdk 30 and Stellar CLI 30.1. Rebuild the contracts with `npm run build:contracts`.

MIT licensed. Blend's files keep [their own licence](vendor/blend/LICENSE).

# For agents reviewing or changing this project

- `npm install && npm run verify` checks the README's claims on testnet. It is read-only.
- `npm test` runs the contract tests. `SEEDS=100..200 cargo test -p standby --lib long -- --ignored --nocapture` runs more random histories.
- `npm run demo` sends about 90 testnet transactions, takes about 10 minutes and overwrites `deployments/testnet.json`. Set `OUT=deployments/mine.json` to keep the recorded run.
- `npm run keeper -- --once` looks at every loan of the pool once. It may send testnet transactions from its own wallet in `.secrets/`.
- `npm run deploy:launch` deploys the contract behind the "Open your own pool" page and overwrites `deployments/launch.json`. Run it after `demo`, or after changing `contracts/launch`.
- After changing a contract, run `npm run build:contracts`; `demo` and `verify` read `wasm/`. A changed contract makes `verify` fail until `demo` has run again.

| Claim | Code | Test |
|---|---|---|
| The price never exceeds what bound makers would pay | `lastprice`, `committed`, `book::coverage` | `price_is_the_lower_of_market_and_commitments`, `properties_hold_*` |
| One trade cannot raise borrowing power | `lastprice` | `maker_leaves_market_and_one_trade_drains_the_plain_pool_but_not_ours` |
| Makers stay bound through their notice | `book::is_bound`, `book::counted_units` | `leaving_maker_*`, `leaving_makers_are_called_on_first` |
| Lenders are repaid and the borrower keeps the rest | `settle`, `book::raise` | `liquidation_is_paid_by_makers_and_lenders_are_whole` |
| Commitments are spent only in liquidations | `settle`, `fill_auction` | `makers_cannot_be_used_up_outside_a_liquidation` |
| No second loan leans on the same cash | `settle`, `reopen` | `pool_closes_after_a_fill_until_buyers_are_replaced` |
| A borrower cannot block a settlement or profit from a late one | `fill_auction`, `settle` | `stablecoin_collateral_cannot_block_a_settlement`, `a_borrower_gains_nothing_by_waiting_out_the_auction` |
| A tiny liquidation does not close a covered pool | `covers_target`, `commit` | `a_tiny_liquidation_does_not_close_a_covered_pool` |
| A pool is opened with one signature, whole or not at all | `launch::open_pool` | `one_signature_opens_a_pool_that_standby_controls`, `a_feed_without_a_price_is_refused_and_nothing_remains` |
| The pool's limits are final | `bind_pool` | `bind_checks_the_pool_and_takes_it_over` |

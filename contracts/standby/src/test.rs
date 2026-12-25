//! Tests against Blend's own Wasm (pool, pool factory, backstop, Comet), not a mock of it.
extern crate std;

use crate::*;
use demo_market::{DemoMarket, DemoMarketClient};
use demo_token::{DemoToken, DemoTokenClient};
use soroban_sdk::{

    testutils::{Address as _, EnvTestConfig, Ledger, MockAuth, MockAuthInvoke},
    vec, Address, BytesN, Env, IntoVal, String,
};

mod factory {
    soroban_sdk::contractimport!(file = "../../vendor/blend/pool_factory.wasm");
}
mod backstop {
    soroban_sdk::contractimport!(file = "../../vendor/blend/backstop.wasm");
}
mod comet {
    soroban_sdk::contractimport!(file = "../../vendor/blend/comet.wasm");
}

const ONE: i128 = 1_0000000;
const TARGET: i128 = 100_000 * ONE;
const NOTICE: u64 = 7 * 86_400;
const SUPPLY_COLLATERAL: u32 = 2;
const BORROW: u32 = 4;

struct World<'a> {
    e: Env,
    operator: Address,
    asset: DemoTokenClient<'a>,
    quote: DemoTokenClient<'a>,
    market: DemoMarketClient<'a>,
    book: StandbyClient<'a>,
    factory: factory::Client<'a>,
    backstop: backstop::Client<'a>,
    /// Reads prices from the book.
    pool: blend_pool::Client<'a>,
    lender: Address,
}

fn terms(w: &(Address, Address, Address, Address)) -> Terms {
    Terms {
        operator: w.0.clone(),
        asset: w.1.clone(),
        quote: w.2.clone(),
        reference: w.3.clone(),
        target_units: TARGET,
        min_price: 9000000,
        notice_secs: NOTICE,
        fee_bps: 400,
        bounty_bps: 50,
    }
}

fn reserve(index: u32, c_factor: u32, l_factor: u32, cap: i128) -> blend_pool::ReserveConfig {
    blend_pool::ReserveConfig {
        index,
        decimals: 7,
        c_factor,
        l_factor,
        util: 8000000,
        max_util: 9500000,
        r_base: 100000,
        r_one: 500000,
        r_two: 5000000,
        r_three: 1_5000000,
        reactivity: 20,
        supply_cap: cap,
        enabled: true,
    }
}

impl World<'_> {
    fn new() -> Self {
        let e = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
        e.mock_all_auths();
        e.cost_estimate().budget().reset_unlimited();
        e.ledger().with_mut(|l| {
            l.timestamp = 1_800_000_000;
            l.sequence_number = 1_000;
            l.min_temp_entry_ttl = 1_000_000;
            l.min_persistent_entry_ttl = 1_000_000;
            l.max_entry_ttl = 9_999_999;
        });
        let operator = Address::generate(&e);
        let token = |name: &str| {
            let n = String::from_str(&e, name);
            DemoTokenClient::new(&e, &e.register(DemoToken, (n.clone(), n)))
        };
        let (asset, quote, blnd) = (token("tBOND"), token("USDC"), token("BLND"));
        for t in [&asset, &quote, &blnd] {
            t.mint(&operator, &(10_000_000 * ONE));
        }
        let market = DemoMarketClient::new(
            &e,
            &e.register(DemoMarket, (&operator, &asset.address, &quote.address)),
        );
        market.add(&(50_000 * ONE), &(50_000 * ONE));
        let t = terms(&(
            operator.clone(),
            asset.address.clone(),
            quote.address.clone(),
            market.address.clone(),
        ));
        let book = StandbyClient::new(&e, &e.register(Standby, (t,)));

        // A full Blend v2 deployment.
        let lp = comet::Client::new(&e, &e.register(comet::WASM, ()));
        lp.init(
            &operator,
            &vec![&e, blnd.address.clone(), quote.address.clone()],
            &vec![&e, 8000000, 2000000],
            &vec![&e, 1_000 * ONE, 25 * ONE],
            &30000,
        );
        lp.join_pool(
            &(120_000 * ONE),
            &vec![&e, 2_000_000 * ONE, 2_000_000 * ONE],
            &operator,
        );
        let backstop_id = Address::generate(&e);
        let meta = factory::PoolInitMeta {
            backstop: backstop_id.clone(),
            blnd_id: blnd.address.clone(),
            pool_hash: e.deployer().upload_contract_wasm(blend_pool::WASM),
        };
        let factory = factory::Client::new(&e, &e.register(factory::WASM, (meta,)));
        let none: Vec<(Address, i128)> = vec![&e];
        e.register_at(
            &backstop_id,
            backstop::WASM,
            (
                &lp.address,
                Address::generate(&e),
                &blnd.address,
                &quote.address,
                &factory.address,
                none,
            ),
        );
        let backstop = backstop::Client::new(&e, &backstop_id);
        let lender = Address::generate(&e);
        quote.mint(&lender, &(10_000_000 * ONE));
        let pool = blend_pool::Client::new(&e, &Address::generate(&e));
        let mut w =
            World { e, operator, asset, quote, market, book, factory, backstop, pool, lender };
        let id = w.new_pool(&w.book.address, 1, TARGET, 0);
        w.pool = blend_pool::Client::new(&w.e, &id);
        w
    }

    /// Deploy and activate a Blend pool that reads `oracle`, holding 500k USDC to lend.
    fn new_pool(&self, oracle: &Address, salt: u8, cap: i128, l_factor: u32) -> Address {
        let e = &self.e;
        let id = self.factory.deploy(
            &self.operator,
            &String::from_str(e, "test"),
            &BytesN::from_array(e, &[salt; 32]),
            oracle,
            &1000000,
            &4,
            &0,
        );
        let pool = blend_pool::Client::new(e, &id);
        for (a, c) in [
            (&self.asset.address, reserve(0, 9000000, l_factor, cap)),
            (&self.quote.address, reserve(1, 0, 1_0000000, i64::MAX as i128)),
        ] {
            pool.queue_set_reserve(a, &c);
            pool.set_reserve(a);
        }
        self.backstop.deposit(&self.operator, &id, &(25_000 * ONE));
        pool.set_status(&0);
        self.submit(&pool, &self.lender, 0, &self.quote.address, 500_000 * ONE);
        id
    }

    fn submit(
        &self,
        pool: &blend_pool::Client,
        who: &Address,
        kind: u32,
        address: &Address,
        amount: i128,
    ) {
        let r = blend_pool::Request { request_type: kind, address: address.clone(), amount };
        pool.submit(who, who, who, &vec![&self.e, r]);
    }

    fn can_borrow(&self, pool: &blend_pool::Client, who: &Address, amount: i128) -> bool {
        let r = blend_pool::Request {
            request_type: BORROW,
            address: self.quote.address.clone(),
            amount,
        };
        pool.try_submit(who, who, who, &vec![&self.e, r]).is_ok()
    }

    fn borrower(&self, pool: &blend_pool::Client, collateral: i128, debt: i128) -> Address {
        let who = Address::generate(&self.e);
        self.asset.mint(&who, &collateral);
        self.submit(pool, &who, SUPPLY_COLLATERAL, &self.asset.address, collateral);
        if debt > 0 {
            self.submit(pool, &who, BORROW, &self.quote.address, debt);
        }
        who
    }

    fn bind(&self) {
        self.pool.propose_admin(&self.book.address);
        self.book.bind_pool(&self.pool.address);
    }

    fn maker(&self, units: i128, price: i128) -> (Address, u32) {
        let m = Address::generate(&self.e);
        self.quote.mint(&m, &(units * price + ONE));
        let id = self.book.commit(&m, &(units * ONE), &price);
        (m, id)
    }

    fn pass(&self, secs: u64) {
        self.e.ledger().with_mut(|l| {
            l.timestamp += secs;
            l.sequence_number += (secs / 5) as u32;
        });
    }

    fn price(&self) -> i128 {
        self.book.quote().pool_price.unwrap_or(0)
    }

    /// Everything the contract owes, against what it holds.
    fn assert_solvent(&self, makers: &[Address]) {
        let cash: i128 = self.book.commitments().iter().map(|c| c.cash).sum();
        let (mut quote, mut asset) = (0, 0);
        for m in makers {
            let c = self.book.claimable(m);
            quote += c.quote;
            asset += c.asset;
        }
        let owed = cash + quote + self.book.totals().fee_pot;
        assert!(self.quote.balance(&self.book.address) >= owed);
        assert!(self.asset.balance(&self.book.address) >= asset);
    }

    /// The market sells off until the price is near `price`.
    fn market_falls(&self, sell: i128) {
        self.market.sell(&self.operator, &(sell * ONE));
    }

    fn auction(&self, who: &Address, percent: u32) {
        let (q, a) = (self.quote.address.clone(), self.asset.address.clone());
        self.pool.new_auction(&0, who, &vec![&self.e, q], &vec![&self.e, a], &percent);
    }

    /// Auction as much of a loan as Blend allows, with everything put up as collateral.
    fn largest_auction(&self, who: &Address) -> bool {
        let (q, a) = (self.quote.address.clone(), self.asset.address.clone());
        let mut lot = vec![&self.e, a];
        if self.pool.get_positions(who).collateral.len() == 2 {
            lot.push_back(q.clone());
        }
        let bid = vec![&self.e, q];
        (1..=100).rev().any(|p| self.pool.try_new_auction(&0, who, &bid, &lot, &p).is_ok())
    }
}

// ---- The attack ----

#[test]
fn maker_leaves_market_and_one_trade_drains_the_plain_pool_but_not_ours() {
    let w = World::new();
    w.maker(60_000, 9900000);
    w.maker(40_000, 9700000);
    w.bind();
    let plain = blend_pool::Client::new(&w.e, &w.new_pool(&w.market.address, 2, TARGET, 0));

    // The market's only maker leaves, then a five dollar trade moves the price a hundredfold.
    w.market.walk_away(&9_999);
    let attacker = Address::generate(&w.e);
    w.quote.mint(&attacker, &(50 * ONE));
    w.market.buy(&attacker, &(50 * ONE));
    let spiked = w.book.quote().market_price.unwrap();
    assert!(spiked > 100 * ONE, "{spiked}");

    let a = w.borrower(&plain, 5_000 * ONE, 0);
    let b = w.borrower(&w.pool, 5_000 * ONE, 0);
    assert!(w.can_borrow(&plain, &a, 400_000 * ONE), "plain pool lends 80x the collateral");
    assert_eq!(w.price(), 9820000);
    // 5,000 x 0.982 x 0.9 = 4,419
    assert!(!w.can_borrow(&w.pool, &b, 4_420 * ONE));
    assert!(w.can_borrow(&w.pool, &b, 4_418 * ONE));
}

// ---- Settlement ----

#[test]
fn liquidation_is_paid_by_makers_and_lenders_are_whole() {
    let w = World::new();
    let (m1, _) = w.maker(60_000, 9900000);
    let (m2, _) = w.maker(40_000, 9700000);
    w.bind();
    let who = w.borrower(&w.pool, 80_000 * ONE, 70_000 * ONE);
    w.market_falls(30_000); // to about 0.39
    assert!(w.price() < 4000000);
    w.auction(&who, 100);
    let keeper = Address::generate(&w.e);

    // Early on the auction offers too little collateral for the debt.
    w.pass(100 * 5);
    assert_eq!(w.book.try_settle(&keeper, &who, &100), Err(Ok(Error::AuctionTooDear.into())));

    w.pass(100 * 5 + 5);
    let s = w.book.settle(&keeper, &who, &100);
    assert!(s.cost >= 70_000 * ONE && s.cost < 70_010 * ONE);
    assert_eq!(s.bounty, s.cost * 50 / 10_000);
    assert_eq!(w.quote.balance(&keeper), s.bounty);
    assert!(w.pool.get_positions(&who).liabilities.is_empty());
    assert_eq!(w.pool.get_reserve(&w.quote.address).data.d_supply, 0);

    // Each maker paid exactly its own price; the best price was used first.
    let (c1, c2) = (w.book.claim(&m1), w.book.claim(&m2));
    assert_eq!((c1.asset, c1.quote), (60_000 * ONE, 0));
    let rest = s.cost + s.bounty - 59_400 * ONE;
    assert_eq!(c2.asset, (rest * ONE + 9699999) / 9700000);
    assert_eq!(s.units, c1.asset + c2.asset);
    // The borrower keeps what the debt did not need: about 8,500 of 80,000 units.
    assert_eq!(w.book.claim(&who).asset, s.returned);
    assert_eq!(s.returned, 80_000 * ONE - s.units);
    assert!(s.returned > 8_000 * ONE);
    // What is left stands behind what is left to cover.
    let q = w.book.quote();
    assert_eq!((q.units_to_cover, q.units_covered), (20_000 * ONE, 20_000 * ONE));
    assert_eq!(q.committed_price, 9700000);
    w.assert_solvent(&[m1, m2]);
}

#[test]
fn settle_needs_only_the_keepers_signature() {
    let w = World::new();
    w.maker(100_000, 9900000);
    w.bind();
    let who = w.borrower(&w.pool, 10_000 * ONE, 8_000 * ONE);
    w.market_falls(30_000);
    w.auction(&who, 100);
    w.pass(201 * 5);
    let keeper = Address::generate(&w.e);
    w.book
        .mock_auths(&[MockAuth {
            address: &keeper,
            invoke: &MockAuthInvoke {
                contract: &w.book.address,
                fn_name: "settle",
                args: (&keeper, &who, 100u32).into_val(&w.e),
                sub_invokes: &[],
            },
        }])
        .settle(&keeper, &who, &100);
}

#[test]
fn half_covered_pool_still_settles_every_loan() {
    let w = World::new();
    let (m, _) = w.maker(50_000, 9900000);
    w.bind();
    // Half covered: collateral counts at half, so 60k units borrow at most 26.7k.
    let a = w.borrower(&w.pool, 60_000 * ONE, 26_000 * ONE);
    let b = w.borrower(&w.pool, 40_000 * ONE, 17_500 * ONE);
    w.market_falls(90_000);
    w.auction(&a, 100);
    w.auction(&b, 100);
    w.pass(201 * 5);
    let k = Address::generate(&w.e);
    let half = w.book.settle(&k, &a, &50);
    assert!((half.cost - 13_000 * ONE).abs() < 10 * ONE);
    w.book.settle(&k, &a, &100);
    w.book.settle(&k, &b, &100);
    assert_eq!(w.pool.get_reserve(&w.quote.address).data.d_supply, 0);
    w.assert_solvent(&[m, a, b]);
}

#[test]
fn makers_cannot_be_used_up_outside_a_liquidation() {
    let w = World::new();
    w.maker(100_000, 9900000);
    let k = Address::generate(&w.e);
    let who = Address::generate(&w.e);
    assert_eq!(w.book.try_settle(&k, &who, &100), Err(Ok(Error::PoolNotBound.into())));
    w.bind();
    assert!(w.book.try_settle(&k, &who, &100).is_err());
    assert_eq!(w.book.commitments().get(0).unwrap().units, TARGET);
}

#[test]
fn settle_refuses_when_makers_cannot_pay_the_whole_debt() {
    let w = World::new();
    let (_, id) = w.maker(100_000, 9900000);
    w.maker(6_250, 9000000);
    w.bind();
    let who = w.borrower(&w.pool, 50_000 * ONE, 40_000 * ONE);
    w.book.give_notice(&id);
    w.pass(NOTICE); // the borrower ignored a week of warning and nobody liquidated
    w.auction(&who, 100);
    w.pass(201 * 5);
    let k = Address::generate(&w.e);
    assert!(w.book.try_settle(&k, &who, &100).is_err());
    assert!(w.book.try_settle(&k, &who, &10).is_ok(), "a part still works");
}

// ---- Attacks found in review ----

/// Blend must sell a stroop of stablecoin put up as collateral along with the bonds. That once left
/// it behind in this contract's name, which made every settlement of the loan fail.
#[test]
fn stablecoin_collateral_cannot_block_a_settlement() {
    for extra in [10, 3_000 * ONE, 20_000 * ONE] {
        let w = World::new();
        let (m, _) = w.maker(100_000, 9900000);
        w.bind();
        let who = w.borrower(&w.pool, 50_000 * ONE, 40_000 * ONE);
        w.quote.mint(&who, &extra);
        w.submit(&w.pool, &who, SUPPLY_COLLATERAL, &w.quote.address, extra);
        w.market_falls(30_000);
        let (q, a) = (w.quote.address.clone(), w.asset.address.clone());
        let bonds_only = w.pool.try_new_auction(&0, &who, &vec![&w.e, q], &vec![&w.e, a], &100);
        assert!(bonds_only.is_err(), "Blend insists on both");
        assert!(w.largest_auction(&who));
        w.pass(201 * 5);
        let s = w.book.settle(&Address::generate(&w.e), &who, &100);
        // Their stablecoin pays first; makers pay the rest.
        let near = |x: i128, y: i128| (x - y).abs() < 10 * ONE;
        assert!(near(s.cost, 40_000 * ONE - extra), "{s:?}");
        assert_eq!(w.pool.get_reserve(&w.quote.address).data.d_supply, 0);
        assert_eq!(s.units + s.returned, 50_000 * ONE);
        w.assert_solvent(&[m, who]);
    }
}

#[test]
fn stablecoin_beyond_the_debt_goes_back_to_the_borrower() {
    let w = World::new();
    let (m, _) = w.maker(100_000, 9900000);
    w.bind();
    let who = w.borrower(&w.pool, 50_000 * ONE, 40_000 * ONE);
    w.quote.mint(&who, &(41_000 * ONE));
    w.submit(&w.pool, &who, SUPPLY_COLLATERAL, &w.quote.address, 41_000 * ONE);
    w.market_falls(9_000_000); // the bond is worth next to nothing
    assert!(w.largest_auction(&who));
    w.pass(201 * 5);
    let s = w.book.settle(&Address::generate(&w.e), &who, &100);
    assert_eq!((s.cost, s.units), (0, 0), "makers need not pay");
    assert!((w.book.claim(&who).quote - 1_000 * ONE).abs() < 10 * ONE);
    assert_eq!(w.pool.get_reserve(&w.quote.address).data.d_supply, 0);
    w.assert_solvent(&[m, who]);
}

/// Blend lets off all of the debt by ledger 400 of an auction. A borrower once could wait for that,
/// settle its own loan and walk away with the collateral while the backstop was left with the debt.
#[test]
fn a_borrower_gains_nothing_by_waiting_out_the_auction() {
    let mut kept = std::vec::Vec::new();
    for ledgers in [200, 300, 399, 450] {
        let w = World::new();
        let (m, _) = w.maker(100_000, 9900000);
        w.bind();
        let who = w.borrower(&w.pool, 50_000 * ONE, 40_000 * ONE);
        w.market_falls(30_000);
        w.auction(&who, 100);
        w.pass((ledgers + 1) * 5);
        let credit = |w: &World| w.pool.get_reserve(&w.quote.address).data.backstop_credit;
        let before = credit(&w);
        let s = w.book.settle(&who, &who, &100);
        let debt = w.pool.get_positions(&w.backstop.address).liabilities.get(1).unwrap_or(0);
        assert!(credit(&w) - before >= debt, "the backstop is paid what it has to bear");
        assert!((s.cost + s.made_up - 40_000 * ONE).abs() < 10 * ONE, "{s:?}");
        kept.push(s.returned);
        w.assert_solvent(&[m, who]);
    }
    assert!(kept.iter().all(|k| (k - kept[0]).abs() < 10 * ONE), "{kept:?}");
}

#[test]
fn an_old_auction_of_a_loan_under_water_still_settles() {
    let w = World::new();
    let (m, _) = w.maker(100_000, 9900000);
    w.maker(100_000, 9000000);
    w.bind();
    let who = w.borrower(&w.pool, 50_000 * ONE, 44_000 * ONE);
    let id = w.book.commitments().get(0).unwrap().id;
    w.book.give_notice(&id);
    w.pass(NOTICE);
    w.book.withdraw(&id); // only buyers at 0.90 are left, for a debt of 0.88 a unit and the bounty
    w.pass(700 * 86_400);
    w.auction(&who, 100);
    w.pass(201 * 5);
    let k = Address::generate(&w.e);
    assert_eq!(w.book.try_settle(&k, &who, &100), Err(Ok(Error::AuctionTooDear.into())));
    w.pass(60 * 5);
    let s = w.book.settle(&k, &who, &100);
    assert_eq!(s.returned, 0, "all of the collateral goes towards the debt");
    assert!(s.made_up > 0);
    w.assert_solvent(&[m, who]);
}

/// Settling a loan of one bond once closed the whole pool until someone promised to buy 6,250.
#[test]
fn a_tiny_liquidation_does_not_close_a_covered_pool() {
    let tiny = |w: &World| {
        let who = w.borrower(&w.pool, ONE, 8800000);
        w.market.sell(&w.operator, &(3_000 * ONE)); // to 0.89
        assert!(w.largest_auction(&who));
        w.pass(201 * 5);
        w.book.settle(&who, &who, &100);
    };
    // With a few units to spare it stays open.
    let w = World::new();
    w.maker(100_010, 9900000);
    w.bind();
    tiny(&w);
    assert_eq!(w.pool.get_config().status, 0);
    assert_eq!(w.book.quote().units_to_cover, TARGET);

    // Covered to the last unit it closes, and the maker can make good for just that.
    let w = World::new();
    let (m, id) = w.maker(100_000, 9900000);
    w.bind();
    tiny(&w);
    assert_eq!(w.pool.get_config().status, 4);
    w.quote.mint(&m, &(10 * ONE));
    let other = w.book.try_commit(&m, &ONE, &9800000);
    assert_eq!(other, Err(Ok(Error::TooSmall.into())), "only at the price already promised");
    assert_eq!(w.book.commit(&m, &ONE, &9900000), id);
    assert_eq!(w.book.commitments().len(), 1);
    w.book.reopen();
    assert_eq!(w.pool.get_config().status, 0);
}

#[test]
fn adding_to_a_promise_keeps_fees_and_cash_right() {
    let w = World::new();
    w.book.fund_fees(&w.operator, &(10_000 * ONE));
    let (m, id) = w.maker(50_000, ONE);
    w.pass(365 * 86_400 / 10); // 200 on 50k
    w.quote.mint(&m, &(50_000 * ONE));
    assert_eq!(w.book.commit(&m, &(50_000 * ONE), &ONE), id);
    w.pass(365 * 86_400 / 10); // 400 on 100k
    assert!((w.book.claimable(&m).quote - 600 * ONE).abs() < 100);
    assert_eq!(w.book.try_commit(&m, &0, &ONE), Err(Ok(Error::BadAmount.into())));
    w.book.give_notice(&id);
    w.quote.mint(&m, &(10_000 * ONE));
    assert_ne!(w.book.commit(&m, &(10_000 * ONE), &ONE), id, "a leaving promise is left alone");
    w.assert_solvent(&[m]);
}

/// The best promises are used first, so the price for other loans can move towards the lower ones.
/// It never passes the lowest promise there is, which is at least `min_price`.
#[test]
fn a_liquidation_lowers_the_price_no_further_than_the_lowest_promise() {
    let w = World::new();
    w.maker(50_000, 9900000);
    w.maker(50_000, 9000000);
    w.bind();
    let who = w.borrower(&w.pool, 60_000 * ONE, 50_000 * ONE);
    w.market_falls(30_000);
    w.auction(&who, 100);
    w.pass(201 * 5);
    w.book.settle(&Address::generate(&w.e), &who, &100);
    let q = w.book.quote();
    assert_eq!(q.units_covered, q.units_to_cover);
    assert_eq!(q.committed_price, 9000000);
}

// ---- Price ----

#[test]
fn price_is_the_lower_of_market_and_commitments() {
    let w = World::new();
    assert_eq!(w.price(), 1, "no buyers, next to nothing");
    w.maker(50_000, 9900000);
    assert_eq!(w.price(), 4950000, "units without a buyer count as nothing");
    w.maker(50_000, 9700000);
    assert_eq!(w.price(), 9800000);
    w.maker(50_000, 9900000);
    assert_eq!(w.price(), 9900000, "best promises count first");
    w.market_falls(10_000);
    assert_eq!(w.price(), w.book.quote().market_price.unwrap());
}

#[test]
fn stablecoin_price_passes_through() {
    let w = World::new();
    let p = w.book.lastprice(&Asset::Stellar(w.quote.address.clone())).unwrap();
    assert_eq!(p.price, ONE);
    assert!(w.book.lastprice(&Asset::Stellar(w.operator.clone())).is_none());
}

#[test]
fn leaving_maker_is_wound_down_gradually_while_still_bound() {
    let w = World::new();
    let (m, id) = w.maker(100_000, 9900000);
    let before = w.quote.balance(&m);
    w.book.give_notice(&id);
    let mut last = w.price();
    assert_eq!(last, 9900000);
    for quarter in 1..=4 {
        assert_eq!(w.book.quote().cash, 99_000 * ONE, "all cash stays callable");
        assert_eq!(w.book.try_withdraw(&id), Err(Ok(Error::StillBound.into())));
        w.pass(NOTICE / 4);
        assert!(last - w.price() <= 9900000 / 3 + 2, "no cliff");
        last = w.price();
        assert!((last - [6600000, 3300000, 1, 1][quarter - 1]).abs() <= 1);
    }
    w.book.withdraw(&id);
    assert_eq!(w.quote.balance(&m) - before, 99_000 * ONE);
}

#[test]
fn leaving_maker_still_pays_for_a_liquidation() {
    let w = World::new();
    let (_, id) = w.maker(100_000, 9900000);
    w.bind();
    let who = w.borrower(&w.pool, 100_000 * ONE, 88_000 * ONE);
    w.book.give_notice(&id);
    // The price winds down to nothing, then a slow liquidator still has the last quarter.
    w.pass(NOTICE * 3 / 4);
    assert_eq!(w.price(), 1);
    w.pass(NOTICE / 4 - 1_100);
    w.auction(&who, 100);
    w.pass(201 * 5);
    let s = w.book.settle(&Address::generate(&w.e), &who, &100);
    assert_eq!(s.units + s.returned, 100_000 * ONE);
    assert_eq!(w.pool.get_reserve(&w.quote.address).data.d_supply, 0);
}

#[test]
fn pool_closes_after_a_fill_until_buyers_are_replaced() {
    let w = World::new();
    w.maker(100_000, 9900000);
    w.bind();
    let calm = w.borrower(&w.pool, 30_000 * ONE, 20_000 * ONE);
    let who = w.borrower(&w.pool, 40_000 * ONE, 35_000 * ONE);
    w.market.sell(&w.operator, &(5_000 * ONE)); // to 0.83
    w.auction(&who, 100);
    w.pass(201 * 5);
    assert_eq!(w.book.try_reopen(), Ok(Ok(())), "nothing to do yet");
    w.book.settle(&Address::generate(&w.e), &who, &100);

    // The remaining borrower keeps the same committed price.
    let q = w.book.quote();
    assert_eq!((q.units_to_cover, q.committed_price), (60_000 * ONE, 9900000));
    // Nobody new can lean on the cash that backs that loan, but it can be repaid.
    assert_eq!(w.pool.get_config().status, 4);
    let new = Address::generate(&w.e);
    w.asset.mint(&new, &ONE);
    let r = blend_pool::Request {
        request_type: SUPPLY_COLLATERAL,
        address: w.asset.address.clone(),
        amount: ONE,
    };
    assert!(w.pool.try_submit(&new, &new, &new, &vec![&w.e, r]).is_err());
    w.submit(&w.pool, &calm, 5, &w.quote.address, 1_000 * ONE);

    assert_eq!(w.book.try_reopen(), Err(Ok(Error::NotCovered.into())));
    w.maker(100_000, 9000000);
    assert_eq!(w.book.try_reopen(), Err(Ok(Error::NotCovered.into())), "too cheap");
    w.maker(40_000, 9900000);
    w.book.reopen();
    assert_eq!(w.pool.get_config().status, 0);
    assert_eq!(w.book.quote().units_to_cover, TARGET);
}

#[test]
fn leaving_makers_are_called_on_first() {
    let w = World::new();
    let (stays, _) = w.maker(100_000, 9900000);
    let (later, id2) = w.maker(20_000, 9500000);
    let (soon, id3) = w.maker(20_000, 9200000);
    w.bind();
    let who = w.borrower(&w.pool, 40_000 * ONE, 30_000 * ONE);
    w.book.give_notice(&id3);
    w.pass(10);
    w.book.give_notice(&id2);
    w.market_falls(30_000);
    w.auction(&who, 100);
    w.pass(201 * 5);
    w.book.settle(&Address::generate(&w.e), &who, &100);
    assert_eq!(w.book.claimable(&soon).asset, 20_000 * ONE);
    let part = w.book.claimable(&later).asset;
    assert!(part > 0 && part < 20_000 * ONE);
    assert_eq!(w.book.claimable(&stays).asset, 0);
}

// ---- Makers ----

#[test]
fn commitment_limits() {
    let w = World::new();
    let m = Address::generate(&w.e);
    w.quote.mint(&m, &TARGET);
    let low = w.book.try_commit(&m, &(50_000 * ONE), &8999999);
    assert_eq!(low, Err(Ok(Error::PriceTooLow.into())));
    let small = w.book.try_commit(&m, &(6_249 * ONE), &9900000);
    assert_eq!(small, Err(Ok(Error::TooSmall.into())));
    for _ in 0..MAX_COMMITMENTS {
        w.maker(6_250, 9900000);
    }
    let full = w.book.try_commit(&m, &(6_250 * ONE), &9900000);
    assert_eq!(full, Err(Ok(Error::BookFull.into())));
    assert_eq!(w.price(), 9900000, "a book full of the smallest promises covers the pool");
}

#[test]
fn expired_makers_do_not_hold_slots() {
    let w = World::new();
    let ids: std::vec::Vec<_> = (0..MAX_COMMITMENTS).map(|_| w.maker(6_250, 9900000)).collect();
    for (_, id) in &ids {
        w.book.give_notice(id);
    }
    w.pass(NOTICE);
    w.maker(100_000, 9900000);
    assert_eq!(w.book.commitments().len(), 1);
    assert_eq!(w.book.claim(&ids[0].0).quote, 61_875_000_000);
}

#[test]
fn cancelling_notice_restores_cover_but_pays_nothing_for_the_gap() {
    let w = World::new();
    w.book.fund_fees(&w.operator, &(10_000 * ONE));
    let (m, id) = w.maker(100_000, 1_0000000);
    w.book.give_notice(&id);
    assert_eq!(w.book.try_give_notice(&id), Err(Ok(Error::AlreadyLeaving.into())));
    w.pass(NOTICE / 2);
    w.book.cancel_notice(&id);
    assert_eq!(w.book.try_cancel_notice(&id), Err(Ok(Error::NotLeaving.into())));
    assert_eq!(w.price(), ONE);
    assert_eq!(w.book.claimable(&m).quote, 0);
}

#[test]
fn fees_accrue_by_cash_and_time_and_stop_when_the_pot_is_empty() {
    let w = World::new();
    w.book.fund_fees(&w.operator, &(1_000 * ONE));
    let (a, _) = w.maker(75_000, ONE);
    let (b, _) = w.maker(25_000, ONE);
    w.pass(365 * 86_400 / 10); // 4% a year on 100k for a tenth of a year: 400
    let near = |x: i128, y: i128| (x - y).abs() < 100;
    assert!(near(w.book.claimable(&a).quote, 300 * ONE));
    assert!(near(w.book.claim(&b).quote, 100 * ONE));
    assert_eq!(w.book.try_reclaim_fees(), Err(Ok(Error::MakersPresent.into())));
    w.pass(365 * 86_400); // would be 4,000; only 600 are left
    assert!(near(w.book.claimable(&a).quote, 750 * ONE));
    assert!(near(w.book.claimable(&b).quote, 150 * ONE));
    w.assert_solvent(&[a, b]);
}

/// A call is simulated on one ledger and runs on a later one, when fees may have started to accrue.
/// It must touch the same entries on both, or the network rejects it.
#[test]
fn calls_touch_the_same_entries_whether_or_not_fees_accrued() {
    let writes = |wait: u64, claim: bool| {
        let w = World::new();
        w.quote.mint(&w.operator, &(1_000 * ONE));
        w.book.fund_fees(&w.operator, &(1_000 * ONE));
        let (m, id) = w.maker(50_000, 9900000);
        w.pass(wait);
        if claim {
            w.book.claim(&m);
        } else {
            w.book.give_notice(&id);
        }
        w.e.cost_estimate().resources().write_entries
    };
    for claim in [false, true] {
        assert_eq!(writes(0, claim), writes(3_600, claim), "claim: {claim}");
    }
}

#[test]
fn only_the_maker_can_leave() {
    let w = World::new();
    let (_, id) = w.maker(100_000, 9900000);
    w.e.set_auths(&[]);
    assert!(w.book.try_give_notice(&id).is_err());
}

// ---- Operator ----

#[test]
fn bind_checks_the_pool_and_takes_it_over() {
    let w = World::new();
    let try_bind = |id: Address| w.book.try_bind_pool(&id).unwrap_err().unwrap();
    let plain = w.new_pool(&w.market.address, 2, TARGET, 0);
    assert_eq!(try_bind(plain), Error::WrongOracle.into());
    let big = w.new_pool(&w.book.address, 3, TARGET + 1, 0);
    assert_eq!(try_bind(big), Error::CapAboveTarget.into());
    let borrowable = w.new_pool(&w.book.address, 4, TARGET, 5000000);
    assert_eq!(try_bind(borrowable), Error::AssetBorrowable.into());
    assert!(w.book.try_bind_pool(&w.pool.address).is_err(), "admin not handed over");

    // A cap raise queued before the handover does not survive it.
    w.pool.queue_set_reserve(&w.asset.address, &reserve(0, 9000000, 0, 10 * TARGET));
    w.bind();
    assert_eq!(w.pool.get_admin(), w.book.address);
    w.pass(8 * 86_400);
    assert!(w.pool.try_set_reserve(&w.asset.address).is_err());
    assert_eq!(try_bind(w.pool.address.clone()), Error::PoolAlreadyBound.into());
}

#[test]
fn unused_fees_return_when_nobody_stands_by() {
    let w = World::new();
    w.book.fund_fees(&w.operator, &(10 * ONE));
    assert_eq!(w.book.reclaim_fees(), 10 * ONE);
}

// ---- Properties, over many random histories ----

struct Rng(u64);
impl Rng {
    fn below(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % n
    }
}

/// Whatever makers, borrowers and the market do:
/// 1. the pool never values the collateral above the cash bound to buy it;
/// 2. the contract can always pay everyone it owes;
/// 3. a loan liquidated within a quarter of the notice period of turning unhealthy can always be
///    settled in full once its auction has fully opened;
/// 4. however old the auction is by then, the borrower gets nothing back before the whole debt is
///    paid, to the pool or to its backstop.
fn random_history(seed: u64) -> u32 {
    let w = World::new();
    let mut r = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut makers = std::vec::Vec::new();
    let mut loans = std::vec::Vec::new();
    let mut people = std::vec::Vec::new();
    let mut settled = 0;
    w.bind();
    w.book.fund_fees(&w.operator, &(500 * ONE));
    makers.push(w.maker(100_000, 9800000).0);
    for _ in 0..30 {
        match r.below(7) {
            0 | 1 if w.book.commitments().len() < MAX_COMMITMENTS => {
                let units = 6_250 + r.below(50_000) as i128;
                makers.push(w.maker(units, 9000000 + r.below(1000000) as i128).0);
            }
            2 => {
                let book = w.book.commitments();
                if !book.is_empty() {
                    let c = book.get(r.below(book.len() as u64) as u32).unwrap();
                    let _ = w.book.try_give_notice(&c.id);
                }
            }
            3 => {
                for c in w.book.commitments().iter() {
                    let _ = w.book.try_withdraw(&c.id);
                }
                if !people.is_empty() {
                    w.book.claim(&people[r.below(people.len() as u64) as usize]);
                }
            }
            4 | 5 => {
                let held = w.asset.balance(&w.pool.address);
                let room = (TARGET - held) / ONE;
                let _ = w.book.try_reopen();
                if room > 1_000 && w.price() > 1 && w.pool.get_config().status == 0 {
                    let who = w.borrower(&w.pool, (500 + r.below(room as u64 - 500) as i128) * ONE, 0);
                    let mine = w.pool.get_positions(&who).collateral.get(0).unwrap();
                    let debt = mine * w.price() / ONE * 9 / 10 * (80 + r.below(20) as i128) / 100;
                    if r.below(3) == 0 {
                        let some = 10 + r.below(3) as i128 * 50 * ONE;
                        w.quote.mint(&who, &some);
                        w.submit(&w.pool, &who, SUPPLY_COLLATERAL, &w.quote.address, some);
                    }
                    if debt > 0 && w.can_borrow(&w.pool, &who, debt) {
                        loans.push(who);
                    }
                }
            }
            _ => {
                let sell = 1 + r.below(8_000) as i128;
                w.market.sell(&w.operator, &(sell * ONE));
            }
        }
        w.pass(r.below(40_000));

        let q = w.book.quote();
        let held = w.asset.balance(&w.pool.address);
        assert!(held * (w.price() - 1) / ONE <= q.cash, "seed {seed}: valued above bound cash");

        // Liquidate whoever Blend says can be.
        loans.retain(|who| {
            let (q, a) = (w.quote.address.clone(), w.asset.address.clone());
            let p = w.pool.get_positions(who);
            let lot =
                if p.collateral.len() == 2 { vec![&w.e, a, q.clone()] } else { vec![&w.e, a] };
            let opened = w.pool.try_new_auction(&0, who, &vec![&w.e, q], &lot, &100).is_ok();
            if !opened {
                return true;
            }
            // Mostly in time, sometimes late, sometimes in two parts.
            let late = if r.below(3) == 0 { r.below(300) } else { 0 };
            w.pass((201 + late) * 5);
            let owed = p.liabilities.get(1).unwrap()
                * w.pool.get_reserve(&w.quote.address).data.d_rate
                / 1_000_000_000_000;
            let own = p.collateral.get(1).unwrap_or(0);
            let (mut paid, mut returned) = (own, 0);
            let parts: &[u32] = if r.below(3) == 0 { &[37, 100] } else { &[100] };
            for part in parts {
                let s = w.book.try_settle(&Address::generate(&w.e), who, part);
                assert!(s.is_ok(), "seed {seed}, {late} late: could not settle: {s:?}");
                let s = s.unwrap().unwrap();
                paid += s.cost + s.made_up;
                returned += s.returned;
            }
            assert!(returned == 0 || paid >= owed - ONE, "seed {seed}: {paid} of {owed}");
            assert!(w.pool.get_positions(who).liabilities.is_empty());
            people.push(who.clone());
            settled += 1;
            let _ = w.book.try_reopen();
            false
        });
        people.extend(makers.drain(..));
        w.assert_solvent(&people);
    }
    settled
}

#[test]
fn properties_hold_seeds_a() {
    assert!((1..=12).map(random_history).sum::<u32>() > 0);
}

#[test]
fn properties_hold_seeds_b() {
    assert!((13..=24).map(random_history).sum::<u32>() > 0);
}

/// `SEEDS=100..200 cargo test -p standby --lib long -- --ignored`
#[test]
#[ignore = "long; run by hand"]
fn properties_hold_long() {
    let range = std::env::var("SEEDS").unwrap_or("100..160".into());
    let (from, to) = range.split_once("..").unwrap();
    let seeds = from.parse::<u64>().unwrap()..to.parse().unwrap();
    std::println!("{} loans liquidated", seeds.map(random_history).sum::<u32>());
}

//! Against Blend's own Wasm and the Standby Wasm that is deployed.
extern crate std;

use crate::*;
use soroban_sdk::testutils::{Address as _, EnvTestConfig, Ledger};

struct World<'a> {
    e: Env,
    launch: LaunchClient<'a>,
    config: Config,
    operator: Address,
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
        let deployer = Address::generate(&e);
        let token = |name: &str| {
            let n = String::from_str(&e, name);
            let id = e.register(demo_token::WASM, (n.clone(), n));
            demo_token::Client::new(&e, &id).mint(&deployer, &(1_000_000 * ONE));
            id
        };
        let (quote, blnd) = (token("USDC"), token("BLND"));
        let lp = e.register(comet::WASM, ());
        comet::Client::new(&e, &lp).init(
            &deployer,
            &vec![&e, blnd.clone(), quote.clone()],
            &vec![&e, 8000000, 2000000],
            &vec![&e, 1_000 * ONE, 25 * ONE],
            &30000,
        );
        let backstop = Address::generate(&e);
        let upload = |wasm: &[u8]| e.deployer().upload_contract_wasm(Bytes::from_slice(&e, wasm));
        let meta = factory::PoolInitMeta {
            backstop: backstop.clone(),
            blnd_id: blnd.clone(),
            pool_hash: upload(pool::WASM),
        };
        let factory = e.register(factory::WASM, (meta,));
        let none: soroban_sdk::Vec<(Address, i128)> = vec![&e];
        e.register_at(
            &backstop,
            backstop::WASM,
            (&lp, Address::generate(&e), &blnd, &quote, &factory, none),
        );
        let config = Config {
            standby: upload(standby::WASM),
            token: upload(demo_token::WASM),
            market: upload(demo_market::WASM),
            factory,
            backstop,
            comet: lp,
            blnd,
            quote,
        };
        let launch = LaunchClient::new(&e, &e.register(Launch, (config.clone(),)));
        let operator = Address::generate(&e);
        World { e, launch, config, operator }
    }

    fn plan(&self) -> Plan {
        Plan {
            name: self.text("Tree bonds"),
            target_units: 50_000 * ONE,
            min_price: 2_0000000,
            notice_secs: 1200,
            fee_bps: 500,
            c_factor: 8_000_000,
            fee_pot: 1_000 * ONE,
        }
    }

    fn text(&self, s: &str) -> String {
        String::from_str(&self.e, s)
    }

    fn salt(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.e, &[n; 32])
    }

    fn demo(&self, n: u8) -> Opened {
        self.launch.open_demo(
            &self.operator,
            &self.salt(n),
            &self.text("Tree bond"),
            &self.text("TREE"),
            &2_5000000,
            &self.plan(),
        )
    }

    fn cash(&self, who: &Address, units: i128) {
        demo_token::Client::new(&self.e, &self.config.quote).mint(who, &(units * ONE));
    }
}

#[test]
fn one_signature_opens_a_pool_that_standby_controls() {
    let w = World::new();
    let o = w.demo(1);
    // `mock_all_auths` accepts only what the operator approves by signing this one call.
    let auths = w.e.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, w.operator);

    let pool = pool::Client::new(&w.e, &o.pool);
    let config = pool.get_config();
    assert_eq!((config.status, config.oracle), (0, o.standby.clone()));
    assert_eq!(pool.get_admin(), o.standby);
    let reserve = pool.get_reserve(&o.asset).config;
    assert_eq!((reserve.supply_cap, reserve.c_factor, reserve.l_factor), (50_000 * ONE, 8_000_000, 0));
    let book = standby::Client::new(&w.e, &o.standby);
    assert_eq!(book.pool(), Some(o.pool.clone()));
    assert_eq!(book.totals().fee_pot, 1_000 * ONE);
    assert_eq!(book.terms().operator, w.operator);
    assert_eq!(book.quote().market_price, Some(2_5000000));
    // The launcher holds nothing.
    for token in [&w.config.quote, &w.config.blnd, &w.config.comet, &o.asset] {
        assert_eq!(demo_token::Client::new(&w.e, token).balance(&w.launch.address), 0);
    }
}

#[test]
fn a_new_pool_lends_only_once_buyers_stand_behind_it() {
    let w = World::new();
    let o = w.demo(1);
    let pool = pool::Client::new(&w.e, &o.pool);
    let (lender, borrower, maker) =
        (Address::generate(&w.e), Address::generate(&w.e), Address::generate(&w.e));
    w.cash(&lender, 100_000);
    w.cash(&maker, 200_000);
    demo_token::Client::new(&w.e, &o.asset).mint(&borrower, &(1_000 * ONE));
    let ask = |kind, address: &Address, units: i128| {
        vec![&w.e, pool::Request { request_type: kind, address: address.clone(), amount: units * ONE }]
    };
    pool.submit(&lender, &lender, &lender, &ask(0, &w.config.quote, 100_000));
    pool.submit(&borrower, &borrower, &borrower, &ask(2, &o.asset, 1_000));
    let loan = ask(4, &w.config.quote, 1_500);
    assert!(pool.try_submit(&borrower, &borrower, &borrower, &loan).is_err());
    standby::Client::new(&w.e, &o.standby).commit(&maker, &(50_000 * ONE), &2_4000000);
    pool.submit(&borrower, &borrower, &borrower, &loan);
}

#[test]
fn a_token_with_its_own_feed_can_be_used() {
    let w = World::new();
    let first = w.demo(1);
    let o = w.launch.open(&w.operator, &w.salt(2), &first.asset, &first.reference, &w.plan());
    assert_eq!((&o.asset, &o.reference), (&first.asset, &first.reference));
    assert_ne!((&o.standby, &o.pool), (&first.standby, &first.pool));
}

#[test]
fn a_feed_without_a_price_is_refused_and_nothing_remains() {
    let w = World::new();
    let first = w.demo(1);
    let stranger = w.config.blnd.clone(); // the feed does not know this one
    let salt = w.salt(2);
    let refused = w.launch.try_open(&w.operator, &salt, &stranger, &first.reference, &w.plan());
    assert_eq!(refused.unwrap_err().unwrap(), Error::NoPrice.into());
    assert_eq!(w.launch.opened(&w.launch.address(&w.operator, &salt)), None);
}

#[test]
fn bad_plans_are_refused() {
    let w = World::new();
    let refuse = |change: &dyn Fn(&mut Plan), error: Error| {
        let mut plan = w.plan();
        change(&mut plan);
        let name = w.text("x");
        let r = w.launch.try_open_demo(&w.operator, &w.salt(9), &name, &name, &ONE, &plan);
        assert_eq!(r.unwrap_err().unwrap(), error.into());
    };
    refuse(&|p| p.c_factor = 0, Error::BadFactor);
    refuse(&|p| p.c_factor = 9_600_000, Error::BadFactor);
    refuse(&|p| p.fee_bps = 0, Error::NoFees);
    refuse(&|p| p.fee_pot = 0, Error::NoFees);
}

#[test]
fn only_pools_opened_here_are_vouched_for() {
    let w = World::new();
    let expected = w.launch.address(&w.operator, &w.salt(7));
    let o = w.demo(7);
    assert_eq!(o.standby, expected);
    assert_eq!(w.launch.opened(&o.standby), Some(o.clone()));
    assert_eq!(w.launch.opened(&o.pool), None);
    // Another operator with the same number gets other addresses.
    assert_ne!(w.launch.address(&Address::generate(&w.e), &w.salt(7)), expected);
}

#[test]
fn many_pools_share_one_backstop() {
    let w = World::new();
    for n in 1..=6 {
        w.demo(n);
    }
}

#[test]
fn it_fits_into_one_transaction() {
    let w = World::new();
    w.demo(1);
    let r = w.e.cost_estimate().resources();
    std::println!("{r:?}");
    // The network's limits, with room to spare.
    assert!(r.instructions < 300_000_000);
    assert!(r.write_entries < 45 && r.write_bytes < 100_000);
}

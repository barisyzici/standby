#![no_std]
//! Opens a lending pool backed by Standby in one transaction.
//!
//! By hand this takes about twenty: deploy Standby and the pool, set both reserves, pay Blend's
//! backstop deposit, activate the pool, hand it over and fund the makers' fees. Here all of it
//! happens or none of it does, and the operator signs once. This contract keeps no money and no
//! rights: the operator is the pool's admin until Standby takes over, all within the call.
//!
//! Only the demo part is testnet-specific: the stablecoin and BLND are tokens anyone can mint, so
//! the call mints what the operator needs. With real ones the operator would bring them.

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, vec,
    xdr::ToXdr, Address, Bytes, BytesN, ContractExecutable, Env, String,
};

pub mod standby {
    soroban_sdk::contractimport!(file = "../../wasm/standby.wasm");
}
mod demo_token {
    soroban_sdk::contractimport!(file = "../../wasm/demo_token.wasm");
}
mod demo_market {
    soroban_sdk::contractimport!(file = "../../wasm/demo_market.wasm");
}
pub mod pool {
    soroban_sdk::contractimport!(file = "../../vendor/blend/pool.wasm");
}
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
/// Backstop tokens put behind the pool. Blend activates none with much less.
const BACKSTOP_DEPOSIT: i128 = 25_000 * ONE;
/// Paid to whoever settles a liquidation, in basis points.
const BOUNTY_BPS: u32 = 50;
/// Dollars on each side of a new demo market. Thin on purpose.
const MARKET_DEPTH: i128 = 5_000 * ONE;

const DAY_LEDGERS: u32 = 17_280;

/// Where Blend is and which code to deploy.
#[contracttype]
#[derive(Clone)]
pub struct Config {
    pub standby: BytesN<32>,
    pub token: BytesN<32>,
    pub market: BytesN<32>,
    pub factory: Address,
    pub backstop: Address,
    pub comet: Address,
    pub blnd: Address,
    /// The stablecoin every pool lends and every maker pays with.
    pub quote: Address,
}

/// What the operator decides. None of it can be changed later.
#[contracttype]
#[derive(Clone)]
pub struct Plan {
    pub name: String,
    /// Most collateral the pool accepts; makers must promise to buy this much.
    pub target_units: i128,
    /// Lowest price a maker may promise.
    pub min_price: i128,
    pub notice_secs: u64,
    pub fee_bps: u32,
    /// How much of the collateral's value can be borrowed, with 7 decimals.
    pub c_factor: u32,
    /// Paid in now for the makers' fees.
    pub fee_pot: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Opened {
    pub operator: Address,
    pub asset: Address,
    pub reference: Address,
    pub standby: Address,
    pub pool: Address,
}

#[contracttype]
enum Key {
    Config,
    Opened(Address),
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The price feed has no positive price for the asset or for the stablecoin.
    NoPrice = 101,
    /// The pool must lend more than nothing and at most 95% of the collateral's value.
    BadFactor = 102,
    /// Buyers must be paid something from the start.
    NoFees = 103,
    BadPrice = 104,
}

#[contractevent]
pub struct PoolOpened {
    #[topic]
    pub operator: Address,
    #[topic]
    pub asset: Address,
    pub standby: Address,
    pub pool: Address,
}

#[contract]
pub struct Launch;

#[contractimpl]
impl Launch {
    pub fn __constructor(e: Env, config: Config) {
        e.storage().instance().set(&Key::Config, &config);
    }

    pub fn config(e: Env) -> Config {
        e.storage().instance().get(&Key::Config).unwrap()
    }

    /// Open a pool for a token that exists and has a SEP-40 price feed. `salt` is any number the
    /// operator has not used before; it fixes the new addresses.
    pub fn open(
        e: Env,
        operator: Address,
        salt: BytesN<32>,
        asset: Address,
        reference: Address,
        plan: Plan,
    ) -> Opened {
        operator.require_auth();
        let c = Self::config(e.clone());
        Self::open_pool(&e, &c, operator, &salt, asset, reference, plan)
    }

    /// Demo: also create the token, and a thin market for it that starts at `price`.
    pub fn open_demo(
        e: Env,
        operator: Address,
        salt: BytesN<32>,
        name: String,
        symbol: String,
        price: i128,
        plan: Plan,
    ) -> Opened {
        operator.require_auth();
        if price <= 0 || MARKET_DEPTH * ONE / price == 0 {
            panic_with_error!(&e, Error::BadPrice);
        }
        let c = Self::config(e.clone());
        let at = |part| Self::salt(&e, &operator, &salt, part);
        let asset = e
            .deployer()
            .with_current_contract(at(0))
            .deploy_contract(ContractExecutable::Wasm(c.token.clone()), (name, symbol));
        let reference = e
            .deployer()
            .with_current_contract(at(1))
            .deploy_contract(ContractExecutable::Wasm(c.market.clone()), (&operator, &asset, &c.quote));
        let units = MARKET_DEPTH * ONE / price;
        demo_token::Client::new(&e, &asset).mint(&operator, &units);
        demo_token::Client::new(&e, &c.quote).mint(&operator, &MARKET_DEPTH);
        demo_market::Client::new(&e, &reference).add(&units, &MARKET_DEPTH);
        Self::open_pool(&e, &c, operator, &salt, asset, reference, plan)
    }

    /// What was opened here with this Standby contract, if it was. Lets an app tell a real pool
    /// from a link to some other contract.
    pub fn opened(e: Env, standby: Address) -> Option<Opened> {
        e.storage().persistent().get(&Key::Opened(standby))
    }

    /// The Standby address that `operator` gets with `salt`. Known before the call, so that a
    /// lost answer can be looked up.
    pub fn address(e: Env, operator: Address, salt: BytesN<32>) -> Address {
        let salt = Self::salt(&e, &operator, &salt, 2);
        e.deployer().with_current_contract(salt).deployed_address()
    }
}

impl Launch {
    /// Bound to the operator, so that nobody can take an address another operator is about to use.
    fn salt(e: &Env, operator: &Address, salt: &BytesN<32>, part: u8) -> BytesN<32> {
        let mut seed = Bytes::from(salt.clone());
        seed.push_back(part);
        seed.append(&operator.clone().to_xdr(e));
        e.crypto().sha256(&seed).into()
    }

    fn open_pool(
        e: &Env,
        c: &Config,
        operator: Address,
        salt: &BytesN<32>,
        asset: Address,
        reference: Address,
        plan: Plan,
    ) -> Opened {
        if plan.c_factor == 0 || plan.c_factor > 9_500_000 {
            panic_with_error!(e, Error::BadFactor);
        }
        if plan.fee_bps == 0 || plan.fee_pot <= 0 {
            panic_with_error!(e, Error::NoFees);
        }
        let here = e.deployer();
        let standby_id = here.with_current_contract(Self::salt(e, &operator, salt, 2)).deploy_contract(
            ContractExecutable::Wasm(c.standby.clone()),
            (standby::Terms {
                operator: operator.clone(),
                asset: asset.clone(),
                quote: c.quote.clone(),
                reference: reference.clone(),
                target_units: plan.target_units,
                min_price: plan.min_price,
                notice_secs: plan.notice_secs,
                fee_bps: plan.fee_bps,
                bounty_bps: BOUNTY_BPS,
            },),
        );
        let book = standby::Client::new(e, &standby_id);
        let feed = standby::Client::new(e, &reference); // any SEP-40 feed answers the same call
        for token in [&asset, &c.quote] {
            match feed.lastprice(&standby::Asset::Stellar(token.clone())) {
                Some(p) if p.price > 0 => {}
                _ => panic_with_error!(e, Error::NoPrice),
            }
        }

        let pool_id = factory::Client::new(e, &c.factory).deploy(
            &operator,
            &plan.name,
            &Self::salt(e, &operator, salt, 3),
            &standby_id,
            &1_000_000,
            &4,
            &0,
        );
        let pool = pool::Client::new(e, &pool_id);
        let reserve = |index, asset: &Address, c_factor, l_factor, supply_cap| {
            let config = pool::ReserveConfig {
                index,
                decimals: demo_token::Client::new(e, asset).decimals(),
                c_factor,
                l_factor,
                util: 8_000_000,
                max_util: 9_500_000,
                r_base: 100_000,
                r_one: 500_000,
                r_two: 5_000_000,
                r_three: 1_5000000,
                reactivity: 20,
                supply_cap,
                enabled: true,
            };
            pool.queue_set_reserve(asset, &config);
            pool.set_reserve(asset);
        };
        reserve(0, &asset, plan.c_factor, 0, plan.target_units);
        reserve(1, &c.quote, 0, 1_0000000, i64::MAX as i128);

        Self::back(e, c, &operator, &pool_id);
        pool.set_status(&0);
        pool.propose_admin(&standby_id);
        book.bind_pool(&pool_id);

        demo_token::Client::new(e, &c.quote).mint(&operator, &plan.fee_pot);
        book.fund_fees(&operator, &plan.fee_pot);

        let opened =
            Opened { operator: operator.clone(), asset, reference, standby: standby_id, pool: pool_id };
        let key = Key::Opened(opened.standby.clone());
        e.storage().persistent().set(&key, &opened);
        e.storage().persistent().extend_ttl(&key, 30 * DAY_LEDGERS, 60 * DAY_LEDGERS);
        e.storage().instance().extend_ttl(30 * DAY_LEDGERS, 60 * DAY_LEDGERS);
        PoolOpened {
            operator,
            asset: opened.asset.clone(),
            standby: opened.standby.clone(),
            pool: opened.pool.clone(),
        }
        .publish(e);
        opened
    }

    /// Pay Blend's backstop deposit, in demo money.
    fn back(e: &Env, c: &Config, operator: &Address, pool: &Address) {
        let comet = comet::Client::new(e, &c.comet);
        let supply = comet.get_total_supply();
        // One token's share of the pool, with a little over for rounding.
        let most = |token: &Address| {
            let share = comet.get_balance(token) * BACKSTOP_DEPOSIT / supply;
            let amount = share + share / 100 + 1;
            demo_token::Client::new(e, token).mint(operator, &amount);
            amount
        };
        let limits = vec![e, most(&c.blnd), most(&c.quote)];
        comet.join_pool(&BACKSTOP_DEPOSIT, &limits, operator);
        backstop::Client::new(e, &c.backstop).deposit(operator, pool, &BACKSTOP_DEPOSIT);
    }
}

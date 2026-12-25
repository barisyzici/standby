#![no_std]
//! A thin market for the demo: one constant-product pair whose spot price is served as a SEP-40
//! feed, the way a naive oracle reads a thin exchange. Its price moves only through real trades,
//! so the demo attack is a trade and not a setter call. For testnet and tests only.

use soroban_sdk::{
    contract, contractimpl, contracttype, panic_with_error, token::TokenClient, vec, Address, Env,
    Symbol, Vec,
};

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Market {
    pub maker: Address,
    pub asset: Address,
    pub quote: Address,
    pub asset_reserve: i128,
    pub quote_reserve: i128,
}

#[soroban_sdk::contracterror]
#[derive(Clone, Copy)]
#[repr(u32)]
pub enum Error {
    BadAmount = 1,
    Empty = 2,
}

const KEY: Symbol = soroban_sdk::symbol_short!("market");
const ONE: i128 = 10_000_000;

#[contract]
pub struct DemoMarket;

fn load(e: &Env) -> Market {
    e.storage().instance().extend_ttl(30 * 17_280, 60 * 17_280);
    e.storage().instance().get(&KEY).unwrap()
}

fn save(e: &Env, m: &Market) {
    e.storage().instance().set(&KEY, m);
}

#[contractimpl]
impl DemoMarket {
    pub fn __constructor(e: Env, maker: Address, asset: Address, quote: Address) {
        save(&e, &Market { maker, asset, quote, asset_reserve: 0, quote_reserve: 0 });
    }

    /// The single market maker adds liquidity.
    pub fn add(e: Env, asset_in: i128, quote_in: i128) {
        let mut m = load(&e);
        m.maker.require_auth();
        if asset_in <= 0 || quote_in <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        let here = e.current_contract_address();
        TokenClient::new(&e, &m.asset).transfer(&m.maker, &here, &asset_in);
        TokenClient::new(&e, &m.quote).transfer(&m.maker, &here, &quote_in);
        m.asset_reserve += asset_in;
        m.quote_reserve += quote_in;
        save(&e, &m);
    }

    /// The market maker walks away with `bps` of both sides. Nothing stops it: that is the point.
    pub fn walk_away(e: Env, bps: i128) {
        let mut m = load(&e);
        m.maker.require_auth();
        if bps <= 0 || bps >= 10_000 {
            panic_with_error!(&e, Error::BadAmount);
        }
        let (a, q) = (m.asset_reserve * bps / 10_000, m.quote_reserve * bps / 10_000);
        let here = e.current_contract_address();
        TokenClient::new(&e, &m.asset).transfer(&here, &m.maker, &a);
        TokenClient::new(&e, &m.quote).transfer(&here, &m.maker, &q);
        m.asset_reserve -= a;
        m.quote_reserve -= q;
        save(&e, &m);
    }

    /// Buy the asset with `quote_in`. No fee.
    pub fn buy(e: Env, buyer: Address, quote_in: i128) -> i128 {
        buyer.require_auth();
        let mut m = load(&e);
        if quote_in <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        if m.quote_reserve == 0 {
            panic_with_error!(&e, Error::Empty);
        }
        let out = m.asset_reserve * quote_in / (m.quote_reserve + quote_in);
        let here = e.current_contract_address();
        TokenClient::new(&e, &m.quote).transfer(&buyer, &here, &quote_in);
        TokenClient::new(&e, &m.asset).transfer(&here, &buyer, &out);
        m.asset_reserve -= out;
        m.quote_reserve += quote_in;
        save(&e, &m);
        out
    }

    /// Sell the asset for quote. No fee.
    pub fn sell(e: Env, seller: Address, asset_in: i128) -> i128 {
        seller.require_auth();
        let mut m = load(&e);
        if asset_in <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        if m.asset_reserve == 0 {
            panic_with_error!(&e, Error::Empty);
        }
        let out = m.quote_reserve * asset_in / (m.asset_reserve + asset_in);
        let here = e.current_contract_address();
        TokenClient::new(&e, &m.asset).transfer(&seller, &here, &asset_in);
        TokenClient::new(&e, &m.quote).transfer(&here, &seller, &out);
        m.asset_reserve += asset_in;
        m.quote_reserve -= out;
        save(&e, &m);
        out
    }

    pub fn market(e: Env) -> Market {
        load(&e)
    }

    /// Spot price of the asset; the quote token is worth 1.
    pub fn lastprice(e: Env, asset: Asset) -> Option<PriceData> {
        let m = load(&e);
        let price = match asset {
            Asset::Stellar(a) if a == m.quote => ONE,
            Asset::Stellar(a) if a == m.asset && m.asset_reserve > 0 => {
                m.quote_reserve * ONE / m.asset_reserve
            }
            _ => return None,
        };
        Some(PriceData { price, timestamp: e.ledger().timestamp() })
    }

    pub fn price(e: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        Self::lastprice(e, asset).filter(|p| p.timestamp == timestamp)
    }

    pub fn prices(e: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        let p = Self::lastprice(e.clone(), asset)?;
        (records > 0).then(|| vec![&e, p])
    }

    pub fn decimals(_e: Env) -> u32 {
        7
    }

    pub fn resolution(_e: Env) -> u32 {
        1
    }

    pub fn base(e: Env) -> Asset {
        Asset::Other(Symbol::new(&e, "USD"))
    }

    pub fn assets(e: Env) -> Vec<Asset> {
        let m = load(&e);
        vec![&e, Asset::Stellar(m.asset), Asset::Stellar(m.quote)]
    }
}

#![no_std]
//! Standby: buyers a lending pool can count on.
//!
//! Makers lock stablecoin behind a promise to buy a pool's collateral at a price they choose. They
//! earn a fee for standing by and must give notice before they leave. A Blend v2 pool reads this
//! contract as its SEP-40 oracle and never values the collateral above what those makers are bound
//! to pay. When a borrower is liquidated, `settle` fills Blend's auction with the makers' cash.
//!
//! Commitments can be spent only through a Blend liquidation of the bound pool, so nobody can use
//! them up by selling into the book beforehand.

mod book;
mod types;

#[cfg(test)]
mod test;

use book::{mul_div_ceil, mul_div_floor, BPS, INDEX_SCALE, YEAR};
use soroban_sdk::{
    contract, contractclient, contractevent, contractimpl, panic_with_error, token, vec, Address,
    Env, Vec,
};
pub use types::*;

/// Blend's own pool Wasm, as published for testnet (see vendor/blend).
pub mod blend_pool {
    soroban_sdk::contractimport!(file = "../../vendor/blend/pool.wasm");
}

/// Commitments are kept in one sorted list, so its length is bounded.
pub const MAX_COMMITMENTS: u32 = 24;
/// Each new commitment covers at least 1/16 of the target. Sixteen of them already cover the pool,
/// so filling every slot with small promises cannot keep it uncovered.
const MIN_COMMITMENT_FRACTION: i128 = 16;

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 60 * DAY_LEDGERS;

// Blend request types.
const WITHDRAW_COLLATERAL: u32 = 3;
const REPAY: u32 = 5;
const FILL_USER_LIQUIDATION: u32 = 6;

// Blend pool statuses an admin can set.
const POOL_ACTIVE: u32 = 0;
const POOL_FROZEN: u32 = 4;

#[contractclient(name = "PriceFeedClient")]
pub trait PriceFeed {
    fn decimals(e: Env) -> u32;
    fn resolution(e: Env) -> u32;
    fn base(e: Env) -> Asset;
    fn assets(e: Env) -> Vec<Asset>;
    fn lastprice(e: Env, asset: Asset) -> Option<PriceData>;
    fn price(e: Env, asset: Asset, timestamp: u64) -> Option<PriceData>;
    fn prices(e: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>>;
}

#[contractevent]
pub struct Committed {
    #[topic]
    pub maker: Address,
    pub id: u32,
    pub units: i128,
    pub price: i128,
}

#[contractevent]
pub struct NoticeGiven {
    #[topic]
    pub maker: Address,
    pub id: u32,
    pub free_at: u64,
}

#[contractevent]
pub struct NoticeCancelled {
    #[topic]
    pub maker: Address,
    pub id: u32,
}

#[contractevent]
pub struct Withdrawn {
    #[topic]
    pub maker: Address,
    pub id: u32,
    pub cash: i128,
}

/// One maker's part of a settled liquidation.
#[contractevent]
pub struct Bought {
    #[topic]
    pub maker: Address,
    pub id: u32,
    pub units: i128,
    pub paid: i128,
}

#[contractevent]
pub struct Settled {
    #[topic]
    pub borrower: Address,
    #[topic]
    pub keeper: Address,
    pub units: i128,
    pub cost: i128,
    pub bounty: i128,
    pub returned: i128,
    pub made_up: i128,
}

#[contract]
pub struct Standby;

#[contractimpl]
impl Standby {
    pub fn __constructor(e: Env, terms: Terms) {
        if terms.target_units <= 0
            || terms.min_price <= 0
            || terms.notice_secs == 0
            || terms.fee_bps as i128 > BPS
            || terms.bounty_bps as i128 > BPS
            || terms.asset == terms.quote
        {
            panic_with_error!(&e, Error::BadTerms);
        }
        let scales = (
            10i128.pow(token::TokenClient::new(&e, &terms.asset).decimals()),
            10i128.pow(token::TokenClient::new(&e, &terms.quote).decimals()),
        );
        let s = e.storage().instance();
        s.set(&Key::Scales, &scales);
        s.set(&Key::Terms, &terms);
        s.set(&Key::Book, &book::empty(&e));
        s.set(
            &Key::Totals,
            &Totals { fee_time: e.ledger().timestamp(), ..Default::default() },
        );
    }

    // ---- Operator ----

    /// Take charge of the one pool this book protects. The operator must first have called the
    /// pool's `propose_admin` with this contract.
    ///
    /// From here on nobody can raise the pool's supply cap or change its risk settings: this
    /// contract is the pool's admin and only ever closes and reopens it.
    pub fn bind_pool(e: Env, pool: Address) {
        let terms = Self::terms(e.clone());
        terms.operator.require_auth();
        if e.storage().instance().has(&Key::Pool) {
            panic_with_error!(&e, Error::PoolAlreadyBound);
        }
        let client = blend_pool::Client::new(&e, &pool);
        let config = client.get_config();
        if config.oracle != e.current_contract_address() {
            panic_with_error!(&e, Error::WrongOracle);
        }
        let assets = client.get_reserve_list();
        if config.status != POOL_ACTIVE
            || assets.len() != 2
            || !assets.contains(&terms.asset)
            || !assets.contains(&terms.quote)
        {
            panic_with_error!(&e, Error::PoolNotReady);
        }
        let reserve = client.get_reserve(&terms.asset).config;
        if reserve.supply_cap > terms.target_units {
            panic_with_error!(&e, Error::CapAboveTarget);
        }
        if reserve.l_factor != 0 {
            panic_with_error!(&e, Error::AssetBorrowable);
        }
        client.accept_admin();
        // Drop changes the operator may have queued before handing over.
        client.cancel_set_reserve(&terms.asset);
        client.cancel_set_reserve(&terms.quote);
        e.storage().instance().set(&Key::Pool, &pool);
    }

    /// Open the pool again once makers cover the whole target. Anyone may call.
    ///
    /// Refused if it would lower the committed price by more than 1%, so that nobody can push
    /// borrowers under by reopening on the back of cheap promises.
    pub fn reopen(e: Env) {
        let terms = Self::terms(e.clone());
        let pool =
            Self::pool(e.clone()).unwrap_or_else(|| panic_with_error!(&e, Error::PoolNotBound));
        let mut t = load_totals(&e);
        let book = load_book(&e);
        if !Self::covers_target(&e, &terms, &t, &book) {
            panic_with_error!(&e, Error::NotCovered);
        }
        t.filled_units = 0;
        save_totals(&e, &t);
        blend_pool::Client::new(&e, &pool).set_status(&POOL_ACTIVE);
    }

    /// Add money for commitment fees. Anyone may; it cannot be taken back while makers are present.
    pub fn fund_fees(e: Env, from: Address, amount: i128) {
        from.require_auth();
        if amount <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        let mut t = Self::accrue(&e);
        t.fee_pot += amount;
        save_totals(&e, &t);
        Self::quote_token(&e).transfer(&from, e.current_contract_address(), &amount);
    }

    /// Return unearned fees to the operator once every maker has left.
    pub fn reclaim_fees(e: Env) -> i128 {
        let terms = Self::terms(e.clone());
        terms.operator.require_auth();
        if !load_book(&e).is_empty() {
            panic_with_error!(&e, Error::MakersPresent);
        }
        let mut t = Self::accrue(&e);
        let amount = core::mem::take(&mut t.fee_pot);
        save_totals(&e, &t);
        if amount > 0 {
            Self::quote_token(&e).transfer(
                &e.current_contract_address(),
                &terms.operator,
                &amount,
            );
        }
        amount
    }

    // ---- Makers ----

    /// Promise to buy `units` at `price` and lock the cash for it. Returns the commitment id.
    ///
    /// Promising again at the same price adds to the promise already standing, by any amount. So a
    /// maker can make good at once for the little that a small liquidation used up.
    pub fn commit(e: Env, maker: Address, units: i128, price: i128) -> u32 {
        maker.require_auth();
        let terms = Self::terms(e.clone());
        if price < terms.min_price {
            panic_with_error!(&e, Error::PriceTooLow);
        }
        if units <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        let mut t = Self::accrue(&e);
        let mut book = load_book(&e);
        let cash = mul_div_ceil(units, price, scales(&e).0);

        let same = |c: &Commitment| c.maker == maker && c.price == price && c.notice_at == 0;
        if let Some(at) = book.iter().position(|c| same(&c)) {
            let mut c = book.get_unchecked(at as u32);
            credit_fee(&e, &mut c, &t);
            c.units += units;
            c.cash += cash;
            let id = c.id;
            book.set(at as u32, c);
            save_book(&e, &book);
            save_totals(&e, &t);
            Self::quote_token(&e).transfer(&maker, e.current_contract_address(), &cash);
            Committed { maker, id, units, price }.publish(&e);
            return id;
        }

        if units < mul_div_ceil(terms.target_units, 1, MIN_COMMITMENT_FRACTION) {
            panic_with_error!(&e, Error::TooSmall);
        }
        release_expired(&e, &mut book, terms.notice_secs);
        if book.len() >= MAX_COMMITMENTS {
            panic_with_error!(&e, Error::BookFull);
        }

        let id = t.next_id;
        t.next_id += 1;
        let fee_index = t.fee_index;
        book::insert(
            &mut book,
            Commitment { id, maker: maker.clone(), units, price, cash, notice_at: 0, fee_index },
        );
        save_book(&e, &book);
        save_totals(&e, &t);
        Self::quote_token(&e).transfer(&maker, e.current_contract_address(), &cash);
        Committed { maker, id, units, price }.publish(&e);
        id
    }

    /// Ask to leave. The maker stays bound, unpaid, until the returned time.
    pub fn give_notice(e: Env, id: u32) -> u64 {
        let (mut book, at, mut c) = Self::own(&e, id);
        if c.notice_at != 0 {
            panic_with_error!(&e, Error::AlreadyLeaving);
        }
        let t = Self::accrue(&e);
        credit_fee(&e, &mut c, &t);
        save_totals(&e, &t);
        c.notice_at = e.ledger().timestamp();
        let free_at = c.notice_at + Self::terms(e.clone()).notice_secs;
        book.set(at, c.clone());
        save_book(&e, &book);
        NoticeGiven { maker: c.maker, id, free_at }.publish(&e);
        free_at
    }

    /// Change one's mind and stand by again.
    pub fn cancel_notice(e: Env, id: u32) {
        let (mut book, at, mut c) = Self::own(&e, id);
        if c.notice_at == 0 {
            panic_with_error!(&e, Error::NotLeaving);
        }
        let t = Self::accrue(&e);
        save_totals(&e, &t);
        c.notice_at = 0;
        c.fee_index = t.fee_index;
        book.set(at, c.clone());
        save_book(&e, &book);
        NoticeCancelled { maker: c.maker, id }.publish(&e);
    }

    /// Take the cash back once the notice period is over.
    pub fn withdraw(e: Env, id: u32) -> i128 {
        let (mut book, at, c) = Self::own(&e, id);
        let notice = Self::terms(e.clone()).notice_secs;
        if book::is_bound(&c, e.ledger().timestamp(), notice) {
            panic_with_error!(&e, Error::StillBound);
        }
        book.remove(at);
        save_book(&e, &book);
        Self::quote_token(&e).transfer(&e.current_contract_address(), &c.maker, &c.cash);
        Withdrawn { maker: c.maker, id, cash: c.cash }.publish(&e);
        c.cash
    }

    /// Take out what is owed: a maker's fees and collateral bought, or a borrower's collateral left
    /// over from a settlement.
    pub fn claim(e: Env, maker: Address) -> Credit {
        maker.require_auth();
        let t = Self::accrue(&e);
        save_totals(&e, &t);
        let mut book = load_book(&e);
        let mut earning = false;
        for i in 0..book.len() {
            let mut c = book.get_unchecked(i);
            if c.maker == maker && c.notice_at == 0 {
                earning = true;
                credit_fee(&e, &mut c, &t);
                book.set(i, c);
            }
        }
        save_book(&e, &book);
        let credit = load_credit(&e, &maker);
        e.storage().persistent().remove(&Key::Credit(maker.clone()));
        let here = e.current_contract_address();
        // Also when a fee is still zero, for the same reason as in `add_credit`.
        if credit.quote > 0 || earning {
            Self::quote_token(&e).transfer(&here, &maker, &credit.quote);
        }
        if credit.asset > 0 {
            token::TokenClient::new(&e, &Self::terms(e.clone()).asset)
                .transfer(&here, &maker, &credit.asset);
        }
        credit
    }

    // ---- Liquidation ----

    /// Fill `percent` of a borrower's Blend liquidation auction with the makers' cash.
    ///
    /// Anyone may call. In one transaction the debt is repaid to the pool, makers buy just enough
    /// collateral to pay for it, each at the price it promised, the caller gets the bounty and the
    /// rest of the collateral is set aside for the borrower. It fails, changing nothing, while the
    /// auction offers too little collateral for that.
    ///
    /// Blend lets off more and more of the debt once an auction is 200 ledgers old. The borrower
    /// must not gain from that, or it would pay to wait: collateral left over first makes up for
    /// what was let off, and that money goes to the pool's backstop, which bears unpaid debt.
    pub fn settle(e: Env, keeper: Address, borrower: Address, percent: u32) -> Settlement {
        keeper.require_auth();
        let terms = Self::terms(e.clone());
        let pool =
            Self::pool(e.clone()).unwrap_or_else(|| panic_with_error!(&e, Error::PoolNotBound));
        let mut book = load_book(&e);
        let now = e.ledger().timestamp();
        let budget = book::bound_cash(&book, now, terms.notice_secs);

        let fill = Self::fill_auction(&e, &terms, &pool, &borrower, percent, budget);
        let (received, cost) = (fill.received, fill.cost);
        // Stablecoin the borrower had put up covers what was let off before collateral is sold for it.
        let from_spare = fill.spare.min(fill.let_off);
        let let_off = fill.let_off - from_spare;
        let bounty = mul_div_floor(cost + let_off, terms.bounty_bps as i128, BPS).min(budget - cost);
        let wanted = (cost + bounty + let_off).min(budget);
        let (buys, units, paid) =
            book::raise(&book, wanted, received, scales(&e).0, now, terms.notice_secs);
        if received == 0 || paid < cost + bounty {
            let error =
                if units < received { Error::NotEnoughBuyers } else { Error::AuctionTooDear };
            panic_with_error!(&e, error);
        }
        let made_up = from_spare + paid - cost - bounty;

        let mut t = Self::accrue(&e);
        for i in (0..book.len()).rev() {
            let buy = buys[i as usize];
            if buy.units == 0 {
                continue;
            }
            let mut c = book.get_unchecked(i);
            if c.notice_at == 0 {
                credit_fee(&e, &mut c, &t);
            }
            c.units -= buy.units;
            c.cash -= buy.paid;
            Bought { maker: c.maker.clone(), id: c.id, units: buy.units, paid: buy.paid }
                .publish(&e);
            add_credit(&e, &c.maker, 0, buy.units);
            if c.units == 0 {
                add_credit(&e, &c.maker, c.cash, 0);
                book.remove(i);
            } else {
                book.set(i, c);
            }
        }
        let returned = received - units;
        add_credit(&e, &borrower, fill.spare - from_spare, returned);
        let pool = blend_pool::Client::new(&e, &pool);
        if made_up > 0 {
            Self::quote_token(&e).transfer(&e.current_contract_address(), &pool.address, &made_up);
            // Books the money to the backstop. While the pool is closed Blend refuses; then anyone
            // can call `gulp` once it is open again.
            let _ = pool.try_gulp(&terms.quote);
        }
        // This collateral left the pool, so it needs no buyer. If the makers who are left cover the
        // whole target again, that is all. Otherwise the pool closes to deposits and borrowing
        // until others take their place, or two loans could lean on the same cash.
        t.filled_units += received;
        if Self::covers_target(&e, &terms, &t, &book) {
            t.filled_units = 0;
        } else {
            pool.set_status(&POOL_FROZEN);
        }
        save_book(&e, &book);
        save_totals(&e, &t);
        if bounty > 0 {
            Self::quote_token(&e).transfer(&e.current_contract_address(), &keeper, &bounty);
        }
        Settled { borrower, keeper, units, cost, bounty, returned, made_up }.publish(&e);
        Settlement { units, cost, bounty, returned, made_up }
    }

    // ---- SEP-40: what the pool reads ----

    /// The market price, but never more than bound buyers would pay on average for all the
    /// collateral the pool may hold. Other assets pass through from the reference feed.
    pub fn lastprice(e: Env, asset: Asset) -> Option<PriceData> {
        extend_instance(&e);
        let terms = Self::terms(e.clone());
        let feed = PriceFeedClient::new(&e, &terms.reference);
        let market = feed.lastprice(&asset)?;
        if asset != Asset::Stellar(terms.asset.clone()) {
            return Some(market);
        }
        let quote = feed.lastprice(&Asset::Stellar(terms.quote.clone()))?;
        let (committed, _, _) = Self::committed(&e, &terms, &load_totals(&e), &load_book(&e));
        let price = mul_div_floor(committed, quote.price, scales(&e).1).min(market.price);
        // Without buyers the answer is the smallest price there is, not "no price": Blend cannot
        // open a liquidation without one, and then no loan could be closed when it matters most.
        Some(PriceData { price: price.max(1), timestamp: market.timestamp.min(quote.timestamp) })
    }

    pub fn decimals(e: Env) -> u32 {
        Self::feed(&e).decimals()
    }

    pub fn resolution(e: Env) -> u32 {
        Self::feed(&e).resolution()
    }

    pub fn base(e: Env) -> Asset {
        Self::feed(&e).base()
    }

    pub fn assets(e: Env) -> Vec<Asset> {
        Self::feed(&e).assets()
    }

    /// Past prices exist only for assets passed through: past commitments are not recorded.
    pub fn price(e: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        if asset == Asset::Stellar(Self::terms(e.clone()).asset) {
            return None;
        }
        Self::feed(&e).price(&asset, &timestamp)
    }

    pub fn prices(e: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        if asset == Asset::Stellar(Self::terms(e.clone()).asset) {
            return None;
        }
        Self::feed(&e).prices(&asset, &records)
    }

    // ---- Views ----

    pub fn terms(e: Env) -> Terms {
        e.storage().instance().get(&Key::Terms).unwrap()
    }

    pub fn pool(e: Env) -> Option<Address> {
        e.storage().instance().get(&Key::Pool)
    }

    pub fn commitments(e: Env) -> Vec<Commitment> {
        load_book(&e)
    }

    /// Totals including fees earned up to now.
    pub fn totals(e: Env) -> Totals {
        Self::accrue(&e)
    }

    pub fn quote(e: Env) -> Quote {
        let terms = Self::terms(e.clone());
        let book = load_book(&e);
        let (committed_price, units_covered, units_to_cover) =
            Self::committed(&e, &terms, &load_totals(&e), &book);
        let asset = Asset::Stellar(terms.asset.clone());
        Quote {
            units_to_cover,
            units_covered,
            committed_price,
            market_price: Self::feed(&e).lastprice(&asset).map(|p| p.price),
            pool_price: Self::lastprice(e.clone(), asset).map(|p| p.price),
            cash: book::bound_cash(&book, e.ledger().timestamp(), terms.notice_secs),
        }
    }

    /// What `claim` would pay out now.
    pub fn claimable(e: Env, maker: Address) -> Credit {
        let t = Self::accrue(&e);
        let mut credit = load_credit(&e, &maker);
        for c in load_book(&e).iter() {
            if c.maker == maker && c.notice_at == 0 {
                credit.quote += fee_due(&c, &t);
            }
        }
        credit
    }
}

impl Standby {
    fn feed(e: &Env) -> PriceFeedClient<'_> {
        PriceFeedClient::new(e, &Self::terms(e.clone()).reference)
    }

    fn quote_token(e: &Env) -> token::TokenClient<'_> {
        token::TokenClient::new(e, &Self::terms(e.clone()).quote)
    }

    /// Load a commitment and require its maker's signature.
    fn own(e: &Env, id: u32) -> (Vec<Commitment>, u32, Commitment) {
        let book = load_book(e);
        let at = book::position(&book, id)
            .unwrap_or_else(|| panic_with_error!(e, Error::NoSuchCommitment));
        let c = book.get_unchecked(at);
        c.maker.require_auth();
        (book, at, c)
    }

    /// (average committed price, units covered, units to cover).
    ///
    /// The average runs over the target, less collateral that liquidations took out of the pool.
    /// Units without a buyer count as worth nothing.
    fn committed(
        e: &Env,
        terms: &Terms,
        t: &Totals,
        book: &Vec<Commitment>,
    ) -> (i128, i128, i128) {
        let units = terms.target_units - t.filled_units;
        if units <= 0 {
            return (0, 0, 0);
        }
        let scale = scales(e).0;
        let now = e.ledger().timestamp();
        let (value, covered) = book::coverage(book, units, scale, now, terms.notice_secs);
        (mul_div_floor(value, scale, units), covered, units)
    }

    /// Whether the makers present cover the whole target, liquidated part included, without lowering
    /// the committed price by more than 1%.
    fn covers_target(e: &Env, terms: &Terms, t: &Totals, book: &Vec<Commitment>) -> bool {
        let (before, _, _) = Self::committed(e, terms, t, book);
        let whole = Totals { filled_units: 0, ..t.clone() };
        let (after, covered, units) = Self::committed(e, terms, &whole, book);
        covered >= units && after >= before - before / 100
    }

    /// Totals with the fee index brought up to now. Pays only what the pot holds.
    fn accrue(e: &Env) -> Totals {
        let mut t = load_totals(e);
        let now = e.ledger().timestamp();
        let elapsed = (now - t.fee_time) as i128;
        t.fee_time = now;
        let cash = book::earning_cash(&load_book(e));
        if elapsed == 0 || cash == 0 || t.fee_pot == 0 {
            return t;
        }
        let rate = Self::terms(e.clone()).fee_bps as i128;
        let earned = mul_div_floor(cash, rate * elapsed, BPS * YEAR).min(t.fee_pot);
        t.fee_index += mul_div_floor(earned, INDEX_SCALE, cash);
        t.fee_pot -= earned;
        t
    }

    /// Take over part of the auction, repay its debt and withdraw its collateral.
    fn fill_auction(
        e: &Env,
        terms: &Terms,
        pool: &Address,
        borrower: &Address,
        percent: u32,
        budget: i128,
    ) -> Fill {
        let here = e.current_contract_address();
        let asset = token::TokenClient::new(e, &terms.asset);
        let quote = token::TokenClient::new(e, &terms.quote);
        let pool = blend_pool::Client::new(e, pool);
        let (asset_before, quote_before) = (asset.balance(&here), quote.balance(&here));

        // Blend rejects a request that has nothing to do, so ask only for what this fill brings.
        // A borrower may have put up stablecoin besides the collateral, and that comes along too.
        let auction = pool.get_auction(&0, borrower);
        let age = e.ledger().sequence().saturating_sub(auction.block);
        let debt = auction.bid.get(terms.quote.clone()).unwrap_or(0);
        let (due, let_off) = book::auction_debt(debt, percent, age);
        let comes = |token: &Address| {
            book::auction_lot(auction.lot.get(token.clone()).unwrap_or(0), percent, age) > 0
        };
        let request = |request_type: u32, address: &Address, amount: i128| blend_pool::Request {
            request_type,
            address: address.clone(),
            amount,
        };
        let mut requests = vec![e, request(FILL_USER_LIQUIDATION, borrower, percent as i128)];
        // Blend caps the repayment at the debt and the withdrawal at the position.
        if due > 0 {
            requests.push_back(request(REPAY, &terms.quote, budget));
        }
        for token in [&terms.asset, &terms.quote] {
            if comes(token) {
                requests.push_back(request(WITHDRAW_COLLATERAL, token, i64::MAX as i128));
            }
        }

        quote.approve(&here, &pool.address, &budget, &e.ledger().sequence());
        let left = pool.submit_with_allowance(&here, &here, &here, &requests);
        quote.approve(&here, &pool.address, &0, &e.ledger().sequence());
        if !left.liabilities.is_empty() || !left.collateral.is_empty() || !left.supply.is_empty() {
            panic_with_error!(e, Error::ForeignPosition);
        }
        // Measured on balances: what actually moved.
        let spent = quote_before - quote.balance(&here);
        Fill {
            received: asset.balance(&here) - asset_before,
            cost: spent.max(0),
            spare: (-spent).max(0),
            let_off: if let_off > 0 {
                mul_div_ceil(let_off, pool.get_reserve(&terms.quote).data.d_rate, INDEX_SCALE)
            } else {
                0
            },
        }
    }
}

/// What taking over an auction moved.
struct Fill {
    /// Collateral received.
    received: i128,
    /// Quote the makers have to come up with.
    cost: i128,
    /// Quote received beyond the debt, when the borrower had put up stablecoin too.
    spare: i128,
    /// Debt that Blend let off because the auction was old.
    let_off: i128,
}

/// Free the slots of makers whose notice has run out; their cash waits for them in `claim`.
fn release_expired(e: &Env, book: &mut Vec<Commitment>, notice: u64) {
    let now = e.ledger().timestamp();
    for i in (0..book.len()).rev() {
        let c = book.get_unchecked(i);
        if !book::is_bound(&c, now, notice) {
            add_credit(e, &c.maker, c.cash, 0);
            book.remove(i);
        }
    }
}

fn fee_due(c: &Commitment, t: &Totals) -> i128 {
    mul_div_floor(c.cash, t.fee_index - c.fee_index, INDEX_SCALE)
}

fn credit_fee(e: &Env, c: &mut Commitment, t: &Totals) {
    add_credit(e, &c.maker, fee_due(c, t), 0);
    c.fee_index = t.fee_index;
}

/// Writes even when there is nothing to add: a fee that is zero when the call is simulated may not
/// be when it runs, and by then the entry must have been declared.
fn add_credit(e: &Env, maker: &Address, quote: i128, asset: i128) {
    let mut credit = load_credit(e, maker);
    credit.quote += quote;
    credit.asset += asset;
    let key = Key::Credit(maker.clone());
    e.storage().persistent().set(&key, &credit);
    e.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn load_credit(e: &Env, maker: &Address) -> Credit {
    e.storage()
        .persistent()
        .get(&Key::Credit(maker.clone()))
        .unwrap_or_default()
}

/// 10^decimals of (asset, quote).
fn scales(e: &Env) -> (i128, i128) {
    e.storage().instance().get(&Key::Scales).unwrap()
}

fn load_totals(e: &Env) -> Totals {
    e.storage().instance().get(&Key::Totals).unwrap()
}

fn save_totals(e: &Env, t: &Totals) {
    e.storage().instance().set(&Key::Totals, t);
    extend_instance(e);
}

fn load_book(e: &Env) -> Vec<Commitment> {
    e.storage().instance().get(&Key::Book).unwrap()
}

fn save_book(e: &Env, book: &Vec<Commitment>) {
    e.storage().instance().set(&Key::Book, book);
}

fn extend_instance(e: &Env) {
    e.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

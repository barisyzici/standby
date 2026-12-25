//! Pure arithmetic of the book: no storage, no calls.

use crate::types::Commitment;
use soroban_sdk::{Env, Vec};

pub const INDEX_SCALE: i128 = 1_000_000_000_000;
pub const BPS: i128 = 10_000;
pub const YEAR: i128 = 31_536_000;

pub fn mul_div_floor(a: i128, b: i128, d: i128) -> i128 {
    a * b / d
}

pub fn mul_div_ceil(a: i128, b: i128, d: i128) -> i128 {
    (a * b + d - 1) / d
}

/// A maker is bound until the notice period has fully passed.
pub fn is_bound(c: &Commitment, now: u64, notice: u64) -> bool {
    c.notice_at == 0 || now < c.notice_at + notice
}

/// Units that count towards the price. A standing maker counts in full. A leaving maker is wound
/// down in a straight line over the first three quarters of its notice, and stays bound to buy
/// everything until the end. So borrowers never see a cliff, and a loan that turns unhealthy at any
/// point leaves liquidators at least the last quarter to settle it against cash still locked.
pub fn counted_units(c: &Commitment, now: u64, notice: u64) -> i128 {
    if c.notice_at == 0 {
        return c.units;
    }
    let wind_down = (notice - notice / 4) as i128;
    let left = wind_down - (now - c.notice_at) as i128;
    if left <= 0 {
        return 0;
    }
    mul_div_floor(c.units, left, wind_down)
}

/// Cash the best promises would pay for the first `units`, and how many of them have a buyer.
pub fn coverage(
    book: &Vec<Commitment>,
    units: i128,
    unit_scale: i128,
    now: u64,
    notice: u64,
) -> (i128, i128) {
    let mut left = units;
    let mut value = 0;
    for c in book.iter() {
        if left == 0 {
            break;
        }
        let take = counted_units(&c, now, notice).min(left);
        value += mul_div_floor(take, c.price, unit_scale);
        left -= take;
    }
    (value, units - left)
}

/// Insert keeping the best price first; earlier promises win ties.
pub fn insert(book: &mut Vec<Commitment>, c: Commitment) {
    let mut at = book.len();
    for (i, other) in book.iter().enumerate() {
        if other.price < c.price {
            at = i as u32;
            break;
        }
    }
    book.insert(at, c);
}

/// What one maker buys in a settlement, and pays for it.
#[derive(Clone, Copy)]
pub struct Purchase {
    pub units: i128,
    pub paid: i128,
}

/// The order in which makers are called on: those leaving first, soonest gone first, so that cash
/// which will still be here next week is spared; then standing makers, best price first.
fn calling_order(book: &Vec<Commitment>) -> [u32; crate::MAX_COMMITMENTS as usize] {
    let mut order = [0; crate::MAX_COMMITMENTS as usize];
    let mut n = 0;
    for (i, c) in book.iter().enumerate() {
        if c.notice_at == 0 {
            continue;
        }
        let mut at = n;
        while at > 0 && book.get_unchecked(order[at - 1]).notice_at > c.notice_at {
            order[at] = order[at - 1];
            at -= 1;
        }
        order[at] = i as u32;
        n += 1;
    }
    for (i, c) in book.iter().enumerate() {
        if c.notice_at == 0 {
            order[n] = i as u32;
            n += 1;
        }
    }
    order
}

/// Raise `cash` by selling to bound makers at the prices they promised. Returns the purchases by
/// position in the book and the units they add up to, or `None` if the makers cannot pay that much.
pub fn raise(
    book: &Vec<Commitment>,
    cash: i128,
    unit_scale: i128,
    now: u64,
    notice: u64,
) -> Option<([Purchase; crate::MAX_COMMITMENTS as usize], i128)> {
    let mut buys = [Purchase { units: 0, paid: 0 }; crate::MAX_COMMITMENTS as usize];
    let mut left = cash;
    let mut units = 0;
    for i in calling_order(book).into_iter().take(book.len() as usize) {
        if left == 0 {
            break;
        }
        let c = book.get_unchecked(i);
        if !is_bound(&c, now, notice) {
            continue;
        }
        let buy = if c.cash <= left {
            Purchase { units: c.units, paid: c.cash }
        } else {
            let units = mul_div_ceil(left, unit_scale, c.price).min(c.units);
            Purchase { units, paid: left }
        };
        buys[i as usize] = buy;
        units += buy.units;
        left -= buy.paid;
    }
    (left == 0).then_some((buys, units))
}

/// Cash behind promises that can still be called on.
pub fn bound_cash(book: &Vec<Commitment>, now: u64, notice: u64) -> i128 {
    book.iter()
        .filter(|c| is_bound(c, now, notice))
        .map(|c| c.cash)
        .sum()
}

/// Cash that is earning the commitment fee: makers who have not asked to leave.
pub fn earning_cash(book: &Vec<Commitment>) -> i128 {
    book.iter().filter(|c| c.notice_at == 0).map(|c| c.cash).sum()
}

pub fn position(book: &Vec<Commitment>, id: u32) -> Option<u32> {
    book.iter().position(|c| c.id == id).map(|i| i as u32)
}

pub fn empty(e: &Env) -> Vec<Commitment> {
    Vec::new(e)
}

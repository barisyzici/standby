#![no_std]
//! Demo money: a SEP-41 token anyone can mint. For testnet and tests only.

use soroban_sdk::{
    contract, contractimpl, contracttype, panic_with_error, token::TokenInterface, Address, Env,
    MuxedAddress, String,
};

#[contracttype]
enum Key {
    Name,
    Symbol,
    Balance(Address),
    Allowance(Address, Address),
}

#[contracttype]
struct Allowance {
    amount: i128,
    expires: u32,
}

#[soroban_sdk::contracterror]
#[derive(Clone, Copy)]
#[repr(u32)]
pub enum Error {
    BadAmount = 1,
    LowBalance = 2,
    LowAllowance = 3,
}

const TTL: u32 = 60 * 17_280;

#[contract]
pub struct DemoToken;

fn balance(e: &Env, who: &Address) -> i128 {
    e.storage().persistent().get(&Key::Balance(who.clone())).unwrap_or(0)
}

fn set_balance(e: &Env, who: &Address, amount: i128) {
    let key = Key::Balance(who.clone());
    e.storage().persistent().set(&key, &amount);
    e.storage().persistent().extend_ttl(&key, TTL / 2, TTL);
    e.storage().instance().extend_ttl(TTL / 2, TTL);
}

fn debit(e: &Env, from: &Address, amount: i128) {
    if amount < 0 {
        panic_with_error!(e, Error::BadAmount);
    }
    let left = balance(e, from) - amount;
    if left < 0 {
        panic_with_error!(e, Error::LowBalance);
    }
    set_balance(e, from, left);
}

fn transfer(e: &Env, from: &Address, to: &Address, amount: i128) {
    debit(e, from, amount);
    set_balance(e, to, balance(e, to) + amount);
}

fn spend(e: &Env, from: &Address, spender: &Address, amount: i128) {
    let key = Key::Allowance(from.clone(), spender.clone());
    let left = DemoToken::allowance(e.clone(), from.clone(), spender.clone()) - amount;
    if left < 0 {
        panic_with_error!(e, Error::LowAllowance);
    }
    if let Some(a) = e.storage().temporary().get::<_, Allowance>(&key) {
        e.storage().temporary().set(&key, &Allowance { amount: left, expires: a.expires });
    }
}

#[contractimpl]
impl DemoToken {
    pub fn __constructor(e: Env, name: String, symbol: String) {
        e.storage().instance().set(&Key::Name, &name);
        e.storage().instance().set(&Key::Symbol, &symbol);
    }

    /// Open faucet: this money is worth nothing.
    pub fn mint(e: Env, to: Address, amount: i128) {
        if amount <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        set_balance(&e, &to, balance(&e, &to) + amount);
    }
}

#[contractimpl]
impl TokenInterface for DemoToken {
    fn allowance(e: Env, from: Address, spender: Address) -> i128 {
        match e.storage().temporary().get::<_, Allowance>(&Key::Allowance(from, spender)) {
            Some(a) if a.expires >= e.ledger().sequence() => a.amount,
            _ => 0,
        }
    }

    fn approve(e: Env, from: Address, spender: Address, amount: i128, expires: u32) {
        from.require_auth();
        if amount < 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        let key = Key::Allowance(from, spender);
        e.storage().temporary().set(&key, &Allowance { amount, expires });
        let live = expires.saturating_sub(e.ledger().sequence());
        if amount > 0 && live > 0 {
            e.storage().temporary().extend_ttl(&key, live, live);
        }
    }

    fn balance(e: Env, id: Address) -> i128 {
        balance(&e, &id)
    }

    fn transfer(e: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        transfer(&e, &from, &to.address(), amount);
    }

    fn transfer_from(e: Env, spender: Address, from: Address, to: Address, amount: i128) {
        spender.require_auth();
        spend(&e, &from, &spender, amount);
        transfer(&e, &from, &to, amount);
    }

    fn burn(e: Env, from: Address, amount: i128) {
        from.require_auth();
        debit(&e, &from, amount);
    }

    fn burn_from(e: Env, spender: Address, from: Address, amount: i128) {
        spender.require_auth();
        spend(&e, &from, &spender, amount);
        debit(&e, &from, amount);
    }

    fn decimals(_e: Env) -> u32 {
        7
    }

    fn name(e: Env) -> String {
        e.storage().instance().get(&Key::Name).unwrap()
    }

    fn symbol(e: Env) -> String {
        e.storage().instance().get(&Key::Symbol).unwrap()
    }
}

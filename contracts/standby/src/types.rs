use soroban_sdk::{contracterror, contracttype, Address, Symbol};

/// SEP-40 asset identifier.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// Terms of a book. Fixed at deployment; there is no setter.
#[contracttype]
#[derive(Clone, Debug)]
pub struct Terms {
    /// Hands over the pool once and reclaims unused fees once every maker has left. Nothing else.
    pub operator: Address,
    /// The collateral the makers promise to buy.
    pub asset: Address,
    /// The stablecoin they pay with. It must also be what the pool lends.
    pub quote: Address,
    /// SEP-40 market price feed. The pool never sees more than this price.
    pub reference: Address,
    /// Collateral units that need a buyer: the pool's supply cap.
    pub target_units: i128,
    /// Lowest price a maker may commit to (quote units per whole asset).
    pub min_price: i128,
    /// How long a maker stays bound after asking to leave.
    pub notice_secs: u64,
    /// Yearly commitment fee, in basis points of the cash locked.
    pub fee_bps: u32,
    /// Paid by makers to whoever settles a liquidation, in basis points of its cost.
    pub bounty_bps: u32,
}

/// One maker's binding promise to buy `units` at `price`, with the cash locked.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Commitment {
    pub id: u32,
    pub maker: Address,
    /// Collateral units still to buy.
    pub units: i128,
    /// Quote units per whole asset.
    pub price: i128,
    /// Quote locked behind the remaining units.
    pub cash: i128,
    /// When the maker asked to leave; 0 while standing.
    pub notice_at: u64,
    /// Fee index already credited.
    pub fee_index: i128,
}

/// Mutable totals of the book.
#[contracttype]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Totals {
    /// Collateral that left the pool in liquidations and since it was last
    /// fully covered.
    pub filled_units: i128,
    /// Fee money not yet earned by anyone.
    pub fee_pot: i128,
    /// Fee earned per unit of cash since deployment, scaled by `INDEX_SCALE`.
    pub fee_index: i128,
    pub fee_time: u64,
    pub next_id: u32,
}

/// Money and collateral someone can take out at any time.
#[contracttype]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Credit {
    pub quote: i128,
    pub asset: i128,
}

/// Everything a front end needs, computed at the current ledger.
#[contracttype]
#[derive(Clone, Debug)]
pub struct Quote {
    /// Units the committed price is averaged over.
    pub units_to_cover: i128,
    /// Units with a buyer, after winding down makers who gave notice.
    pub units_covered: i128,
    /// Average committed price, in quote units per whole asset.
    pub committed_price: i128,
    /// What the pool reads: min(market, committed). `None` only if the market feed has none.
    pub pool_price: Option<i128>,
    pub market_price: Option<i128>,
    /// Cash locked behind promises that can still be called on.
    pub cash: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Settlement {
    /// Collateral bought by makers.
    pub units: i128,
    /// Debt repaid to the pool.
    pub cost: i128,
    /// Paid to the caller.
    pub bounty: i128,
    /// Collateral left over, set aside for the borrower.
    pub returned: i128,
    /// Paid to the backstop for debt that Blend let off because the auction was old.
    pub made_up: i128,
}

#[contracttype]
pub enum Key {
    Terms,
    Totals,
    Book,
    Pool,
    Scales,
    Credit(Address),
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BadTerms = 1,
    BadAmount = 2,
    PriceTooLow = 3,
    TooSmall = 4,
    BookFull = 5,
    NoSuchCommitment = 6,
    AlreadyLeaving = 7,
    NotLeaving = 8,
    StillBound = 9,
    PoolAlreadyBound = 10,
    PoolNotBound = 11,
    /// The pool does not read its prices from this contract.
    WrongOracle = 12,
    /// The pool accepts more collateral than this book was sized for.
    CapAboveTarget = 13,
    /// The collateral must not be borrowable.
    AssetBorrowable = 14,
    /// Taking over the auction left something behind that this book cannot clear.
    ForeignPosition = 15,
    /// The bound makers do not have enough cash for this much debt.
    NotEnoughBuyers = 16,
    /// The auction does not offer enough collateral yet at the makers' prices.
    AuctionTooDear = 17,
    MakersPresent = 18,
    /// The pool must be active and hold exactly this asset and stablecoin.
    PoolNotReady = 19,
    /// Makers do not cover the whole target at a price close to the current one.
    NotCovered = 20,
}

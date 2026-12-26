// What a promise to buy can bring its maker, by the contract's own rules. All amounts in whole units.
const YEAR = 365 * 86_400; // as in the contract

/** Fee earned on `cash` in `secs`, while the pot lasts. */
export const feeFor = (cash, feeBps, secs) => (cash * (feeBps / 10_000) * secs) / YEAR;

/**
 * @param units, price  the promise
 * @param worth         what one unit turns out to be worth if the maker has to buy
 * @param feeBps        yearly fee on the cash locked, in basis points
 * @param pot           money left to pay fees with; when it is empty, fees stop
 * @param earning       cash of the other makers who share that pot (those who gave notice earn nothing)
 */
export function outlook({ units, price, worth, feeBps, pot, earning }) {
  const cash = units * price;
  return {
    cash,
    yearlyFee: feeFor(cash, feeBps, YEAR),
    /** How long the pot pays everyone, this maker included. */
    potSecs: pot / feeFor(cash + earning, feeBps, 1),
    /** Every unit bought at the promised price before any fee was earned. */
    ifCalled: units * (worth - price),
    /** Worth per unit at which a year of fees makes up for having bought everything. */
    breakEven: price * (1 - feeBps / 10_000),
  };
}

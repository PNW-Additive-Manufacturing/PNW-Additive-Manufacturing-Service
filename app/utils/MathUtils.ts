/**
 * Largest amount of dollars the helper accepts. It is far above any real price, and far
 * below the point (about 9 trillion dollars) where cents stop being exact in a double.
 */
const MAX_DOLLARS = 1_000_000_000;

/**
 * Converts dollars to whole cents, dropping any fraction of a cent.
 * Throws a RangeError for NaN, Infinity or an amount beyond a billion dollars, so a
 * bad number can never reach the wallet as a different amount.
 */
export function dollarsToCents(dollars: number) {

    if (typeof dollars !== "number" || !Number.isFinite(dollars) || Math.abs(dollars) > MAX_DOLLARS) {
        throw new RangeError("Amount is not a valid number of dollars.");
    }

    // Gets around floating-point rounding errors such as 9.04 * 100 = 903.9999999999999 and 9.05 * 100 = 905.0000000000001
    // by keeping 12 significant digits before the fraction of a cent is cut off.
    // The old version split the number's text form, which broke on 1e21 (read as $1.00), 1e-7 and negative amounts.
    const cents = Math.trunc(Number((dollars * 100).toPrecision(12)));
    return cents === 0 ? 0 : cents; // never return -0

}

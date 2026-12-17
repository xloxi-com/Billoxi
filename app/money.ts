/**
 * Decimal-safe money helpers. Amounts stay in Shopify decimal strings and
 * integer minor units so zero values are preserved and floats are not used
 * for authoritative totals.
 */

const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);

const THREE_DECIMAL_CURRENCIES = new Set([
  "BHD",
  "IQD",
  "JOD",
  "KWD",
  "LYD",
  "OMR",
  "TND",
]);

export function currencyDecimals(currencyCode: string | null | undefined): number {
  const code = (currencyCode || "USD").trim().toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
}

function stripAmount(value: string): string {
  return value.replace(/,/g, "").trim();
}

/** Null-aware parse: missing/invalid → null; "0" / "0.00" stay valid. */
export function parseMoneyString(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return String(value);
  }
  if (typeof value !== "string") {
    if (typeof value === "object" && value !== null && "amount" in value) {
      return parseMoneyString((value as { amount?: unknown }).amount);
    }
    return null;
  }
  const raw = stripAmount(value);
  if (!raw || !/^[+-]?\d+(\.\d+)?$/.test(raw)) return null;
  return raw;
}

function splitDecimal(amount: string): { sign: bigint; digits: string; scale: number } {
  const negative = amount.startsWith("-");
  const unsigned = amount.replace(/^[+-]/, "");
  const [intPart, fracPart = ""] = unsigned.split(".");
  const digits = `${intPart.replace(/^0+(?=\d)/, "") || "0"}${fracPart}`;
  return {
    sign: negative ? -1n : 1n,
    digits,
    scale: fracPart.length,
  };
}

function pow10(exp: number): bigint {
  let result = 1n;
  for (let i = 0; i < exp; i += 1) result *= 10n;
  return result;
}

export function moneyToScaled(
  amount: string,
  scale: number,
): bigint | null {
  const parsed = parseMoneyString(amount);
  if (parsed == null) return null;
  const parts = splitDecimal(parsed);
  const digits = BigInt(parts.digits || "0");
  if (parts.scale === scale) return parts.sign * digits;
  if (parts.scale < scale) {
    return parts.sign * digits * pow10(scale - parts.scale);
  }
  const divisor = pow10(parts.scale - scale);
  const quotient = digits / divisor;
  const remainder = digits % divisor;
  const roundUp = remainder * 2n >= divisor;
  return parts.sign * (quotient + (roundUp ? 1n : 0n));
}

export function scaledToMoney(value: bigint, scale: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  if (scale === 0) return `${negative ? "-" : ""}${abs.toString()}`;
  const raw = abs.toString().padStart(scale + 1, "0");
  const intPart = raw.slice(0, -scale) || "0";
  const fracPart = raw.slice(-scale);
  return `${negative ? "-" : ""}${intPart}.${fracPart}`;
}

export function formatMoneyAmount(
  amount: string,
  currencyCode: string,
): string | null {
  const decimals = currencyDecimals(currencyCode);
  const scaled = moneyToScaled(amount, decimals);
  if (scaled == null) return null;
  return scaledToMoney(scaled, decimals);
}

export function addMoney(
  left: string,
  right: string,
  currencyCode: string,
): string | null {
  const decimals = currencyDecimals(currencyCode);
  const a = moneyToScaled(left, decimals);
  const b = moneyToScaled(right, decimals);
  if (a == null || b == null) return null;
  return scaledToMoney(a + b, decimals);
}

export function subtractMoney(
  left: string,
  right: string,
  currencyCode: string,
): string | null {
  const decimals = currencyDecimals(currencyCode);
  const a = moneyToScaled(left, decimals);
  const b = moneyToScaled(right, decimals);
  if (a == null || b == null) return null;
  return scaledToMoney(a - b, decimals);
}

export function multiplyMoneyByQuantity(
  unitAmount: string,
  quantity: number,
  currencyCode: string,
): string | null {
  if (!Number.isInteger(quantity) || quantity < 0) return null;
  const decimals = currencyDecimals(currencyCode);
  const unit = moneyToScaled(unitAmount, decimals);
  if (unit == null) return null;
  return scaledToMoney(unit * BigInt(quantity), decimals);
}

/**
 * Divide a line amount by quantity, keeping extra precision so the displayed
 * unit rate can be fractional while the line amount stays authoritative.
 */
export function divideMoneyByQuantity(
  amount: string,
  quantity: number,
  currencyCode: string,
  extraPrecision = 4,
): string | null {
  if (!Number.isInteger(quantity) || quantity <= 0) return null;
  const decimals = currencyDecimals(currencyCode) + extraPrecision;
  const scaled = moneyToScaled(amount, decimals);
  if (scaled == null) return null;
  const qty = BigInt(quantity);
  const quotient = scaled / qty;
  const remainder = scaled % qty;
  const roundUp = remainder * 2n >= qty || remainder * 2n <= -qty;
  const rounded =
    remainder === 0n ? quotient : quotient + (scaled < 0n ? (roundUp ? -1n : 0n) : roundUp ? 1n : 0n);
  return scaledToMoney(rounded, decimals);
}

export function moneyEquals(
  left: string,
  right: string,
  currencyCode: string,
): boolean {
  const decimals = currencyDecimals(currencyCode);
  const a = moneyToScaled(left, decimals);
  const b = moneyToScaled(right, decimals);
  return a != null && b != null && a === b;
}

export function moneyAbsDiff(
  left: string,
  right: string,
  currencyCode: string,
): string | null {
  const diff = subtractMoney(left, right, currencyCode);
  if (diff == null) return null;
  return diff.startsWith("-") ? diff.slice(1) : diff;
}

export function moneyGreaterThan(
  left: string,
  right: string,
  currencyCode: string,
): boolean {
  const decimals = currencyDecimals(currencyCode);
  const a = moneyToScaled(left, decimals);
  const b = moneyToScaled(right, decimals);
  return a != null && b != null && a > b;
}

export function moneyIsZero(amount: string, currencyCode: string): boolean {
  return moneyEquals(amount, "0", currencyCode);
}

export function maxMoneyZero(amount: string, currencyCode: string): string {
  return moneyGreaterThan("0", amount, currencyCode)
    ? formatMoneyAmount("0", currencyCode) || "0"
    : formatMoneyAmount(amount, currencyCode) || amount;
}

export function readMoneyBagAmount(
  bag:
    | {
        shopMoney?: { amount?: unknown; currencyCode?: unknown } | null;
      }
    | null
    | undefined,
): { amount: string; currencyCode: string | null } | null {
  const amount = parseMoneyString(bag?.shopMoney?.amount);
  if (amount == null) return null;
  const currency =
    typeof bag?.shopMoney?.currencyCode === "string"
      ? bag.shopMoney.currencyCode
      : null;
  return { amount, currencyCode: currency };
}

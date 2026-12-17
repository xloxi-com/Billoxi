/**
 * Pure mapper for current Sales Order documents.
 *
 * Monetary basis (Shopify Admin GraphQL/REST 2026-07, verified against REST
 * samples; GraphQL `currentSubtotalPriceSet` prose incorrectly copies
 * `currentTotalPriceSet`):
 *
 * - Line quantity: `currentQuantity` (excludes refunded and removed units).
 * - Line amount: `priceAfterAllDiscountsBeforeTaxesSet` — remaining quantity,
 *   after all discounts, excluding tax. Never historical `discountedTotalSet`.
 * - Line rate, tax exclusive: `originalUnitPriceSet` (pre-discount, tax exclusive).
 * - Line rate, tax inclusive: `originalUnitPriceSet` (pre-discount, tax inclusive).
 * - Displayed Subtotal: gross before discounts, so Subtotal − Discount + Tax +
 *   Shipping reads against Total. Gross = currentSubtotal + currentTotalDiscounts.
 * - Discount: `currentTotalDiscountsSet` (line + order + shipping discounts after
 *   returns). Not subtracted twice.
 * - Tax: `currentTotalTaxSet`. Added only when `taxesIncluded` is false.
 * - Shipping: `currentShippingPriceSet` (tax inclusive iff `taxesIncluded`).
 * - Duties / additional fees: included in reconciliation; they are part of
 *   Shopify current total. Non-zero values that the template cannot itemize
 *   fail displayed-breakdown reconciliation.
 * - Total: `currentTotalPriceSet` (authoritative).
 * - Paid: `totalReceivedSet`. Refunded: `totalRefundedSet`.
 * - Balance due: `totalOutstandingSet`.
 *
 * Historical `taxLines` and `discountAllocations` include refunded/removed
 * quantities and are never used as current allocations.
 */

import { formatQuantityDisplay } from "./sales-order-document";
import {
  addMoney,
  formatMoneyAmount,
  moneyAbsDiff,
  moneyEquals,
  moneyGreaterThan,
  moneyIsZero,
  multiplyMoneyByQuantity,
  readMoneyBagAmount,
  subtractMoney,
  divideMoneyByQuantity,
} from "./money";

export class CurrentSalesOrderMappingError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CurrentSalesOrderMappingError";
    this.code = code;
  }
}

export type CurrentSalesOrderMoneyBag = {
  shopMoney?: { amount?: unknown; currencyCode?: unknown } | null;
  presentmentMoney?: { amount?: unknown; currencyCode?: unknown } | null;
};

export type CurrentSalesOrderLineItemInput = {
  id?: string | null;
  title?: string | null;
  variantTitle?: string | null;
  name?: string | null;
  sku?: string | null;
  quantity?: unknown;
  currentQuantity?: unknown;
  originalUnitPriceSet?: CurrentSalesOrderMoneyBag | null;
  originalTotalSet?: CurrentSalesOrderMoneyBag | null;
  discountedTotalSet?: CurrentSalesOrderMoneyBag | null;
  discountedUnitPriceSet?: CurrentSalesOrderMoneyBag | null;
  discountedUnitPriceAfterAllDiscountsSet?: CurrentSalesOrderMoneyBag | null;
  priceAfterAllDiscountsBeforeTaxesSet?: CurrentSalesOrderMoneyBag | null;
  totalDiscountSet?: CurrentSalesOrderMoneyBag | null;
  discountAllocations?: Array<{
    allocatedAmountSet?: CurrentSalesOrderMoneyBag | null;
  } | null> | null;
  taxLines?: Array<{
    rate?: number | null;
    ratePercentage?: number | null;
    priceSet?: CurrentSalesOrderMoneyBag | null;
  } | null> | null;
  imageUrl?: string;
  variantSku?: string;
  barcode?: string;
  compareAtPrice?: string;
};

export type CurrentSalesOrderMappedLine = {
  id: string;
  title: string;
  variantTitle: string;
  imageUrl: string;
  quantity: string;
  rate: string;
  compareAtPrice: string;
  discount: string;
  discountPercentage: string;
  taxPercentage: string;
  taxAmount: string;
  amount: string;
  sku: string;
  barcode: string;
  currentQuantity: number;
  originalQuantity: number | null;
  effectiveNetUnitPrice: string;
  discountUnknown?: boolean;
  taxUnknown?: boolean;
};

export type CurrentSalesOrderTotalsInput = {
  taxesIncluded?: boolean | null;
  currencyCode?: string | null;
  currentSubtotalLineItemsQuantity?: unknown;
  currentSubtotalPriceSet?: CurrentSalesOrderMoneyBag | null;
  currentTotalDiscountsSet?: CurrentSalesOrderMoneyBag | null;
  currentTotalTaxSet?: CurrentSalesOrderMoneyBag | null;
  currentShippingPriceSet?: CurrentSalesOrderMoneyBag | null;
  currentTotalPriceSet?: CurrentSalesOrderMoneyBag | null;
  currentCartDiscountAmountSet?: CurrentSalesOrderMoneyBag | null;
  currentTotalDutiesSet?: CurrentSalesOrderMoneyBag | null;
  currentTotalAdditionalFeesSet?: CurrentSalesOrderMoneyBag | null;
  totalOutstandingSet?: CurrentSalesOrderMoneyBag | null;
  totalReceivedSet?: CurrentSalesOrderMoneyBag | null;
  totalRefundedSet?: CurrentSalesOrderMoneyBag | null;
  displayFinancialStatus?: string | null;
  cancelledAt?: string | null;
  currentTaxLines?: Array<{
    title?: string | null;
    rate?: number | null;
    ratePercentage?: number | null;
    priceSet?: CurrentSalesOrderMoneyBag | null;
  } | null> | null;
};

export type CurrentSalesOrderTotals = {
  subtotal: string;
  discount: string;
  shippingPrice: string;
  tax: string;
  total: string;
  paidAmount: string;
  balanceDue: string;
  refundedAmount: string;
  duties: string;
  additionalFees: string;
  currencyCode: string;
  currentQuantity: number;
  syncWarning?: string;
  limitation?: string;
  taxInclusiveDiscountLimitation?: boolean;
  reconciliationFailed?: boolean;
};

function requireAmount(
  bag: CurrentSalesOrderMoneyBag | null | undefined,
  field: string,
): { amount: string; currencyCode: string | null } {
  const money = readMoneyBagAmount(bag);
  if (!money) {
    throw new CurrentSalesOrderMappingError(
      "missing-current-money",
      `Missing required current money field: ${field}`,
    );
  }
  return money;
}

function requireCurrencyMatch(
  expected: string,
  actual: string | null,
  field: string,
) {
  if (actual && actual !== expected) {
    throw new CurrentSalesOrderMappingError(
      "currency-mismatch",
      `Currency mismatch on ${field}: expected ${expected}, received ${actual}`,
    );
  }
}

function parseQuantity(value: unknown, field: string): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  throw new CurrentSalesOrderMappingError(
    "missing-current-quantity",
    `Missing or invalid required quantity field: ${field}`,
  );
}

function formatPercent(discount: string, gross: string): string {
  const partScaled = Number(discount);
  const wholeScaled = Number(gross);
  if (!Number.isFinite(partScaled) || !Number.isFinite(wholeScaled) || wholeScaled === 0) {
    return "0.00%";
  }
  return `${((partScaled / wholeScaled) * 100).toFixed(2)}%`;
}

export function mapCurrentSalesOrderLineItems(
  items: CurrentSalesOrderLineItemInput[],
  options: {
    currencyCode: string;
    taxesIncluded: boolean;
    currentTotalDiscounts?: string;
  },
): {
  lineItems: CurrentSalesOrderMappedLine[];
  currentQuantity: number;
  lineAmountSum: string;
  taxInclusiveDiscountLimitation: boolean;
} {
  const currencyCode = options.currencyCode;
  const seen = new Set<string>();
  const lineItems: CurrentSalesOrderMappedLine[] = [];
  let currentQuantity = 0;
  let lineAmountSum = formatMoneyAmount("0", currencyCode) || "0";
  let taxInclusiveDiscountLimitation = false;
  const orderDiscount = formatMoneyAmount(
    options.currentTotalDiscounts ?? "0",
    currencyCode,
  );
  if (orderDiscount == null) {
    throw new CurrentSalesOrderMappingError(
      "invalid-current-money",
      "Current order discount could not be formatted.",
    );
  }
  const orderHasDiscount = moneyGreaterThan(orderDiscount, "0", currencyCode);

  for (const item of items) {
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id) {
      throw new CurrentSalesOrderMappingError(
        "missing-line-id",
        "Current Sales Order line items require a Shopify line item GID.",
      );
    }
    if (seen.has(id)) continue;
    seen.add(id);

    const activeQuantity = parseQuantity(item.currentQuantity, "currentQuantity");
    const originalQuantity =
      item.quantity == null
        ? null
        : typeof item.quantity === "number" &&
            Number.isInteger(item.quantity) &&
            item.quantity >= 0
          ? item.quantity
          : null;

    if (activeQuantity === 0) {
      continue;
    }

    const unit = requireAmount(item.originalUnitPriceSet, "originalUnitPriceSet");
    requireCurrencyMatch(currencyCode, unit.currencyCode, "originalUnitPriceSet");
    const net = requireAmount(
      item.priceAfterAllDiscountsBeforeTaxesSet,
      "priceAfterAllDiscountsBeforeTaxesSet",
    );
    requireCurrencyMatch(
      currencyCode,
      net.currencyCode,
      "priceAfterAllDiscountsBeforeTaxesSet",
    );

    const unitAmount = formatMoneyAmount(unit.amount, currencyCode);
    const netAmount = formatMoneyAmount(net.amount, currencyCode);
    if (unitAmount == null || netAmount == null) {
      throw new CurrentSalesOrderMappingError(
        "invalid-current-money",
        "Current line money could not be formatted.",
      );
    }

    const currentGross = multiplyMoneyByQuantity(
      unitAmount,
      activeQuantity,
      currencyCode,
    );
    if (currentGross == null) {
      throw new CurrentSalesOrderMappingError(
        "invalid-current-gross",
        "Current gross line amount could not be calculated.",
      );
    }

    let commercialDiscount = formatMoneyAmount("0", currencyCode) || "0";
    let discountUnknown = false;
    if (!options.taxesIncluded) {
      const rawDiscount = subtractMoney(currentGross, netAmount, currencyCode);
      if (rawDiscount == null) {
        throw new CurrentSalesOrderMappingError(
          "invalid-current-discount",
          "Current commercial discount could not be calculated.",
        );
      }
      commercialDiscount = moneyGreaterThan("0", rawDiscount, currencyCode)
        ? formatMoneyAmount("0", currencyCode) || "0"
        : rawDiscount;
    } else if (!orderHasDiscount) {
      // taxesIncluded: originalUnitPriceSet includes tax, while
      // priceAfterAllDiscountsBeforeTaxesSet excludes tax. A zero order
      // discount is the only safe confirmation that lines are undiscounted.
      commercialDiscount = formatMoneyAmount("0", currencyCode) || "0";
    } else {
      discountUnknown = true;
      taxInclusiveDiscountLimitation = true;
      commercialDiscount = "";
    }

    const effectiveNetUnitPrice =
      divideMoneyByQuantity(netAmount, activeQuantity, currencyCode) ||
      unitAmount;

    currentQuantity += activeQuantity;
    const nextSum = addMoney(lineAmountSum, netAmount, currencyCode);
    if (nextSum == null) {
      throw new CurrentSalesOrderMappingError(
        "invalid-line-sum",
        "Current line amounts could not be summed.",
      );
    }
    lineAmountSum = nextSum;

    const compareAtPrice =
      !options.taxesIncluded &&
      !discountUnknown &&
      moneyGreaterThan(commercialDiscount || "0", "0", currencyCode)
        ? unitAmount
        : item.compareAtPrice || "";

    lineItems.push({
      id,
      title: item.title?.trim() || item.name?.trim() || "Item",
      variantTitle: item.variantTitle?.trim() || "",
      imageUrl: item.imageUrl || "",
      quantity: formatQuantityDisplay(activeQuantity),
      rate: unitAmount,
      compareAtPrice,
      discount: commercialDiscount,
      discountPercentage: discountUnknown
        ? ""
        : formatPercent(commercialDiscount, currentGross),
      taxPercentage: "",
      taxAmount: "",
      amount: netAmount,
      sku: item.variantSku || item.sku?.trim() || "",
      barcode: item.barcode || "",
      currentQuantity: activeQuantity,
      originalQuantity,
      effectiveNetUnitPrice,
      discountUnknown,
      taxUnknown: true,
    });
  }

  return {
    lineItems,
    currentQuantity,
    lineAmountSum,
    taxInclusiveDiscountLimitation,
  };
}

function requireTotal(
  bag: CurrentSalesOrderMoneyBag | null | undefined,
  field: string,
  currencyCode: string,
): string {
  const money = requireAmount(bag, field);
  requireCurrencyMatch(currencyCode, money.currencyCode, field);
  const formatted = formatMoneyAmount(money.amount, currencyCode);
  if (formatted == null) {
    throw new CurrentSalesOrderMappingError(
      "invalid-current-money",
      `Invalid current money field: ${field}`,
    );
  }
  return formatted;
}

function optionalTotal(
  bag: CurrentSalesOrderMoneyBag | null | undefined,
  currencyCode: string,
): string {
  const money = readMoneyBagAmount(bag);
  if (!money) return formatMoneyAmount("0", currencyCode) || "0";
  requireCurrencyMatch(currencyCode, money.currencyCode, "optional-total");
  return formatMoneyAmount(money.amount, currencyCode) || money.amount;
}

function addAll(
  currencyCode: string,
  amounts: Array<string | null>,
): string | null {
  let total = formatMoneyAmount("0", currencyCode);
  if (total == null) return null;
  for (const amount of amounts) {
    if (amount == null) return null;
    total = addMoney(total, amount, currencyCode);
    if (total == null) return null;
  }
  return total;
}

/**
 * Existing Billoxi template subtotal meaning:
 * displayed Subtotal is the gross line amount before discounts, so
 * Subtotal − Discount + Tax + Shipping reads against Total.
 *
 * REST 2026-07 samples show current_subtotal_price is the current line
 * subtotal after discounts (and after returns), tax-exclusive unless
 * taxesIncluded. GraphQL field prose that equates currentSubtotalPriceSet
 * with the order total is not used as the calculation basis.
 */
export function mapCurrentSalesOrderTotals(
  order: CurrentSalesOrderTotalsInput,
  mapped: {
    lineItems: CurrentSalesOrderMappedLine[];
    currentQuantity: number;
    lineAmountSum: string;
    taxInclusiveDiscountLimitation: boolean;
  },
): CurrentSalesOrderTotals {
  const currencyCode = (order.currencyCode || "USD").trim() || "USD";
  const taxesIncluded = order.taxesIncluded === true;
  const currentNetSubtotal = requireTotal(
    order.currentSubtotalPriceSet,
    "currentSubtotalPriceSet",
    currencyCode,
  );
  const discount = requireTotal(
    order.currentTotalDiscountsSet,
    "currentTotalDiscountsSet",
    currencyCode,
  );
  const tax = requireTotal(
    order.currentTotalTaxSet,
    "currentTotalTaxSet",
    currencyCode,
  );
  const shippingPrice = requireTotal(
    order.currentShippingPriceSet,
    "currentShippingPriceSet",
    currencyCode,
  );
  const total = requireTotal(
    order.currentTotalPriceSet,
    "currentTotalPriceSet",
    currencyCode,
  );
  const paidAmount = requireTotal(
    order.totalReceivedSet,
    "totalReceivedSet",
    currencyCode,
  );
  const outstanding = requireTotal(
    order.totalOutstandingSet,
    "totalOutstandingSet",
    currencyCode,
  );
  const refundedAmount = requireTotal(
    order.totalRefundedSet,
    "totalRefundedSet",
    currencyCode,
  );
  const duties = optionalTotal(order.currentTotalDutiesSet, currencyCode);
  const additionalFees = optionalTotal(
    order.currentTotalAdditionalFeesSet,
    currencyCode,
  );
  const shopifyQty =
    order.currentSubtotalLineItemsQuantity == null
      ? mapped.currentQuantity
      : parseQuantity(
          order.currentSubtotalLineItemsQuantity,
          "currentSubtotalLineItemsQuantity",
        );

  const displayedSubtotal = addMoney(currentNetSubtotal, discount, currencyCode);
  if (displayedSubtotal == null) {
    throw new CurrentSalesOrderMappingError(
      "invalid-subtotal",
      "Current displayed subtotal could not be calculated.",
    );
  }

  const blocking: string[] = [];
  const limitations: string[] = [];

  if (mapped.taxInclusiveDiscountLimitation) {
    limitations.push(
      "Tax-inclusive line discounts cannot be allocated from mixed tax bases. Order discount remains Shopify currentTotalDiscountsSet.",
    );
  }
  if (!moneyIsZero(tax, currencyCode)) {
    limitations.push(
      "Current line tax amounts cannot be derived from historical taxLines; order tax uses currentTotalTaxSet.",
    );
  }
  if (order.currentTaxLines && order.currentTaxLines.length > 0) {
    let taxLineSum = formatMoneyAmount("0", currencyCode) || "0";
    for (const line of order.currentTaxLines) {
      const amount = readMoneyBagAmount(line?.priceSet);
      if (!amount) continue;
      const formatted = formatMoneyAmount(amount.amount, currencyCode);
      if (formatted == null) continue;
      const next = addMoney(taxLineSum, formatted, currencyCode);
      if (next == null) {
        taxLineSum = "";
        break;
      }
      taxLineSum = next;
    }
    if (
      taxLineSum &&
      !moneyEquals(taxLineSum, tax, currencyCode)
    ) {
      limitations.push(
        "Shopify currentTaxLines do not sum to currentTotalTaxSet. The order tax total remains currentTotalTaxSet.",
      );
    }
  }

  if (shopifyQty !== mapped.currentQuantity) {
    blocking.push(
      `Current quantity mismatch: Shopify ${shopifyQty}, mapped ${mapped.currentQuantity}.`,
    );
  }

  if (!taxesIncluded) {
    const lineVsSubtotal = moneyAbsDiff(
      mapped.lineAmountSum,
      currentNetSubtotal,
      currencyCode,
    );
    if (lineVsSubtotal != null && !moneyIsZero(lineVsSubtotal, currencyCode)) {
      blocking.push(
        "Current tax-exclusive line amounts do not match Shopify currentSubtotalPriceSet.",
      );
    }
  }

  if (
    moneyEquals(currentNetSubtotal, total, currencyCode) &&
    !moneyIsZero(shippingPrice, currencyCode)
  ) {
    blocking.push(
      "Shopify currentSubtotalPriceSet equals currentTotalPriceSet while shipping is non-zero.",
    );
  }
  if (
    !taxesIncluded &&
    moneyEquals(currentNetSubtotal, total, currencyCode) &&
    !moneyIsZero(tax, currencyCode)
  ) {
    blocking.push(
      "Tax-exclusive currentSubtotalPriceSet equals currentTotalPriceSet while tax is non-zero.",
    );
  }

  const reconstructed = taxesIncluded
    ? addAll(currencyCode, [
        currentNetSubtotal,
        shippingPrice,
        duties,
        additionalFees,
      ])
    : addAll(currencyCode, [
        currentNetSubtotal,
        tax,
        shippingPrice,
        duties,
        additionalFees,
      ]);

  if (reconstructed == null || !moneyEquals(reconstructed, total, currencyCode)) {
    blocking.push(
      "Displayed monetary breakdown does not reconcile to Shopify currentTotalPriceSet.",
    );
  }

  if (!moneyIsZero(duties, currencyCode) || !moneyIsZero(additionalFees, currencyCode)) {
    blocking.push(
      "Current duties or additional fees are present and are not itemized on the Sales Order template.",
    );
  }

  const afterDiscount = subtractMoney(displayedSubtotal, discount, currencyCode);
  if (
    afterDiscount == null ||
    !moneyEquals(afterDiscount, currentNetSubtotal, currencyCode)
  ) {
    blocking.push(
      "Displayed subtotal and discount do not reconstruct Shopify currentSubtotalPriceSet.",
    );
  }

  const status = (order.displayFinancialStatus || "").toUpperCase();
  if (
    (status === "PAID" || status === "VOIDED" || status === "REFUNDED") &&
    moneyGreaterThan(outstanding, "0", currencyCode)
  ) {
    limitations.push(
      "Shopify outstanding balance is non-zero on a paid, voided, or refunded order.",
    );
  }

  if (order.cancelledAt && status !== "VOIDED" && status !== "REFUNDED") {
    // Keep Shopify current totals; cancellation is reflected by live money bags.
  }

  const reconciliationFailed = blocking.length > 0;

  return {
    subtotal: displayedSubtotal,
    discount,
    shippingPrice,
    tax,
    total,
    paidAmount,
    balanceDue: outstanding,
    refundedAmount,
    duties,
    additionalFees,
    currencyCode,
    currentQuantity: mapped.currentQuantity,
    syncWarning: reconciliationFailed ? blocking.join(" ") : undefined,
    limitation: limitations.length > 0 ? limitations.join(" ") : undefined,
    taxInclusiveDiscountLimitation: mapped.taxInclusiveDiscountLimitation,
    reconciliationFailed,
  };
}

export function currentSalesOrderListTotal(order: {
  currentTotalPriceSet?: CurrentSalesOrderMoneyBag | null;
}): { amount: string; currencyCode: string } {
  const money = requireAmount(order.currentTotalPriceSet, "currentTotalPriceSet");
  const currencyCode = money.currencyCode || "USD";
  const amount = formatMoneyAmount(money.amount, currencyCode);
  if (amount == null) {
    throw new CurrentSalesOrderMappingError(
      "missing-current-money",
      "Missing required current money field: currentTotalPriceSet",
    );
  }
  return { amount, currencyCode };
}

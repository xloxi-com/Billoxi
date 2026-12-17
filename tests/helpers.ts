export function moneyBag(amount: string, currencyCode = "EUR") {
  return {
    shopMoney: { amount, currencyCode },
    presentmentMoney: { amount, currencyCode },
  };
}

export function currentLine(overrides: Record<string, unknown> = {}) {
  return {
    id: "gid://shopify/LineItem/1",
    title: "Item",
    sku: "SKU-1",
    quantity: 1,
    currentQuantity: 1,
    originalUnitPriceSet: moneyBag("10.00"),
    priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
    originalTotalSet: moneyBag("10.00"),
    discountedTotalSet: moneyBag("10.00"),
    ...overrides,
  };
}

export function currentOrderTotals(overrides: Record<string, unknown> = {}) {
  return {
    taxesIncluded: false,
    currencyCode: "EUR",
    currentSubtotalLineItemsQuantity: 1,
    currentSubtotalPriceSet: moneyBag("10.00"),
    currentTotalDiscountsSet: moneyBag("0.00"),
    currentTotalTaxSet: moneyBag("0.00"),
    currentShippingPriceSet: moneyBag("0.00"),
    currentTotalPriceSet: moneyBag("10.00"),
    totalOutstandingSet: moneyBag("10.00"),
    totalReceivedSet: moneyBag("0.00"),
    totalRefundedSet: moneyBag("0.00"),
    displayFinancialStatus: "PENDING",
    ...overrides,
  };
}

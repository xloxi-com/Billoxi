import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  mapCurrentSalesOrderLineItems,
  mapCurrentSalesOrderTotals,
} from "../app/sales-order-current-mapper.ts";
import { currentLine, currentOrderTotals, moneyBag } from "./helpers.ts";

function map(
  items: ReturnType<typeof currentLine>[],
  taxesIncluded: boolean,
  discount = "0.00",
) {
  return mapCurrentSalesOrderLineItems(items, {
    currencyCode: "EUR",
    taxesIncluded,
    currentTotalDiscounts: discount,
  });
}

describe("tax-exclusive and tax-inclusive current Sales Order math", () => {
  it("1 tax-exclusive order without discounts", () => {
    const mapped = map([currentLine()], false);
    const totals = mapCurrentSalesOrderTotals(currentOrderTotals(), mapped);
    assert.equal(mapped.lineItems[0]?.discount, "0.00");
    assert.equal(totals.subtotal, "10.00");
    assert.equal(totals.total, "10.00");
    assert.equal(totals.reconciliationFailed, false);
  });

  it("2 tax-exclusive order with discounts", () => {
    const mapped = map(
      [
        currentLine({
          originalUnitPriceSet: moneyBag("10.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("8.00"),
        }),
      ],
      false,
      "2.00",
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalPriceSet: moneyBag("8.00"),
        currentTotalDiscountsSet: moneyBag("2.00"),
        currentTotalPriceSet: moneyBag("8.00"),
        totalOutstandingSet: moneyBag("8.00"),
      }),
      mapped,
    );
    assert.equal(mapped.lineItems[0]?.discount, "2.00");
    assert.equal(totals.subtotal, "10.00");
    assert.equal(totals.discount, "2.00");
    assert.equal(totals.total, "8.00");
    assert.equal(totals.reconciliationFailed, false);
  });

  it("3 tax-inclusive order without discounts keeps a confirmed zero line discount", () => {
    const mapped = map(
      [
        currentLine({
          originalUnitPriceSet: moneyBag("12.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
        }),
      ],
      true,
      "0.00",
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        taxesIncluded: true,
        currentSubtotalPriceSet: moneyBag("12.00"),
        currentTotalTaxSet: moneyBag("2.00"),
        currentTotalPriceSet: moneyBag("12.00"),
        totalOutstandingSet: moneyBag("12.00"),
      }),
      mapped,
    );
    assert.equal(mapped.lineItems[0]?.discount, "0.00");
    assert.equal(mapped.lineItems[0]?.rate, "12.00");
    assert.equal(mapped.lineItems[0]?.amount, "10.00");
    assert.equal(totals.tax, "2.00");
    assert.equal(totals.total, "12.00");
    assert.equal(totals.reconciliationFailed, false);
  });

  it("4 tax-inclusive genuine discounts are not displayed as a confirmed zero", () => {
    const mapped = map(
      [
        currentLine({
          originalUnitPriceSet: moneyBag("12.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("8.00"),
        }),
      ],
      true,
      "2.00",
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        taxesIncluded: true,
        currentSubtotalPriceSet: moneyBag("10.00"),
        currentTotalDiscountsSet: moneyBag("2.00"),
        currentTotalTaxSet: moneyBag("1.67"),
        currentTotalPriceSet: moneyBag("10.00"),
        totalOutstandingSet: moneyBag("10.00"),
      }),
      mapped,
    );
    assert.equal(mapped.lineItems[0]?.discountUnknown, true);
    assert.equal(mapped.lineItems[0]?.discount, "");
    assert.equal(totals.discount, "2.00");
    assert.equal(totals.taxInclusiveDiscountLimitation, true);
    assert.equal(totals.reconciliationFailed, false);
    // SO-0023-class: tax-inclusive + order discount + non-zero tax must not
    // produce a permanent syncLimitation ("Some line amounts cannot be shown exactly").
    assert.equal(totals.limitation, undefined);
  });

  it("5 multiple VAT rates stay on currentTaxLines, not historical line tax", () => {
    const mapped = map(
      [
        currentLine({
          id: "gid://shopify/LineItem/1",
          taxLines: [{ ratePercentage: 21, priceSet: moneyBag("9.99") }],
        }),
        currentLine({
          id: "gid://shopify/LineItem/2",
          originalUnitPriceSet: moneyBag("5.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("5.00"),
          taxLines: [{ ratePercentage: 9, priceSet: moneyBag("4.44") }],
        }),
      ],
      false,
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalLineItemsQuantity: 2,
        currentSubtotalPriceSet: moneyBag("15.00"),
        currentTotalTaxSet: moneyBag("2.55"),
        currentTotalPriceSet: moneyBag("17.55"),
        totalOutstandingSet: moneyBag("17.55"),
        currentTaxLines: [
          { title: "VAT 21%", ratePercentage: 21, priceSet: moneyBag("2.10") },
          { title: "VAT 9%", ratePercentage: 9, priceSet: moneyBag("0.45") },
        ],
      }),
      mapped,
    );
    assert.equal(mapped.lineItems[0]?.taxUnknown, true);
    assert.equal(totals.tax, "2.55");
    assert.equal(totals.reconciliationFailed, false);
    assert.equal(totals.limitation, undefined);
  });

  it("keeps currentTotalTaxSet when currentTaxLines omit shipping tax", () => {
    const mapped = map([currentLine()], false);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentShippingPriceSet: moneyBag("5.00"),
        currentTotalTaxSet: moneyBag("3.15"),
        currentTotalPriceSet: moneyBag("18.15"),
        totalOutstandingSet: moneyBag("18.15"),
        currentTaxLines: [
          { title: "VAT 21%", ratePercentage: 21, priceSet: moneyBag("2.10") },
        ],
      }),
      mapped,
    );
    assert.equal(totals.tax, "3.15");
    // Soft tax-line vs total mismatch is expected (e.g. shipping tax) and must
    // not surface as a permanent syncLimitation banner.
    assert.equal(totals.limitation, undefined);
    assert.equal(totals.reconciliationFailed, false);
  });

  it("6 zero-rated products keep a zero tax total", () => {
    const mapped = map([currentLine()], false);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({ currentTotalTaxSet: moneyBag("0.00") }),
      mapped,
    );
    assert.equal(totals.tax, "0.00");
    assert.equal(totals.reconciliationFailed, false);
  });

  it("7 shipping with tax included is not taxed twice", () => {
    const mapped = map(
      [
        currentLine({
          originalUnitPriceSet: moneyBag("12.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
        }),
      ],
      true,
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        taxesIncluded: true,
        currentSubtotalPriceSet: moneyBag("12.00"),
        currentShippingPriceSet: moneyBag("6.05"),
        currentTotalTaxSet: moneyBag("3.05"),
        currentTotalPriceSet: moneyBag("18.05"),
        totalOutstandingSet: moneyBag("18.05"),
      }),
      mapped,
    );
    assert.equal(totals.shippingPrice, "6.05");
    assert.equal(totals.total, "18.05");
    assert.equal(totals.reconciliationFailed, false);
  });

  it("8 shipping with tax excluded adds tax once", () => {
    const mapped = map([currentLine()], false);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentShippingPriceSet: moneyBag("5.00"),
        currentTotalTaxSet: moneyBag("3.15"),
        currentTotalPriceSet: moneyBag("18.15"),
        totalOutstandingSet: moneyBag("18.15"),
      }),
      mapped,
    );
    assert.equal(totals.reconciliationFailed, false);
    assert.equal(totals.total, "18.15");
  });

  it("9 shipping discounts stay in current shipping and order discount", () => {
    const mapped = map([currentLine()], false, "5.00");
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentTotalDiscountsSet: moneyBag("5.00"),
        currentShippingPriceSet: moneyBag("0.00"),
        currentTotalPriceSet: moneyBag("10.00"),
        totalOutstandingSet: moneyBag("10.00"),
      }),
      mapped,
    );
    assert.equal(totals.discount, "5.00");
    assert.equal(totals.shippingPrice, "0.00");
    assert.equal(totals.subtotal, "15.00");
    assert.equal(totals.reconciliationFailed, false);
  });

  it("10 order-level discounts are not subtracted twice", () => {
    const mapped = map(
      [
        currentLine({
          originalUnitPriceSet: moneyBag("100.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("90.00"),
        }),
      ],
      false,
      "10.00",
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalPriceSet: moneyBag("90.00"),
        currentTotalDiscountsSet: moneyBag("10.00"),
        currentCartDiscountAmountSet: moneyBag("10.00"),
        currentTotalPriceSet: moneyBag("90.00"),
        totalOutstandingSet: moneyBag("90.00"),
      }),
      mapped,
    );
    assert.equal(totals.subtotal, "100.00");
    assert.equal(totals.total, "90.00");
    assert.equal(totals.reconciliationFailed, false);
  });

  it("11 quantity reduction with an existing discount uses remaining quantity", () => {
    const mapped = map(
      [
        currentLine({
          quantity: 5,
          currentQuantity: 1,
          originalUnitPriceSet: moneyBag("10.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("8.00"),
        }),
      ],
      false,
      "2.00",
    );
    assert.equal(mapped.lineItems[0]?.quantity, "1,00");
    assert.equal(mapped.lineItems[0]?.discount, "2.00");
    assert.equal(mapped.lineItems[0]?.amount, "8.00");
  });

  it("12 removed discounted items are excluded", () => {
    const mapped = map(
      [
        currentLine({
          quantity: 2,
          currentQuantity: 0,
          originalUnitPriceSet: moneyBag("8.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
        }),
      ],
      false,
      "0.00",
    );
    assert.equal(mapped.lineItems.length, 0);
  });

  it("13 free promotional items keep a valid zero amount", () => {
    const mapped = map(
      [
        currentLine({
          originalUnitPriceSet: moneyBag("10.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
        }),
      ],
      false,
      "10.00",
    );
    assert.equal(mapped.lineItems[0]?.amount, "0.00");
    assert.equal(mapped.lineItems[0]?.discount, "10.00");
  });

  it("14 partial refunds keep remaining current amounts", () => {
    const mapped = map(
      [
        currentLine({
          quantity: 3,
          currentQuantity: 1,
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
        }),
      ],
      false,
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        totalRefundedSet: moneyBag("20.00"),
        totalReceivedSet: moneyBag("30.00"),
        totalOutstandingSet: moneyBag("0.00"),
        displayFinancialStatus: "PARTIALLY_REFUNDED",
      }),
      mapped,
    );
    assert.equal(mapped.currentQuantity, 1);
    assert.equal(totals.refundedAmount, "20.00");
    assert.equal(totals.balanceDue, "0.00");
  });

  it("15 full refunds keep a valid current total of zero", () => {
    const mapped = map(
      [
        currentLine({
          quantity: 2,
          currentQuantity: 0,
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
        }),
      ],
      false,
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalLineItemsQuantity: 0,
        currentSubtotalPriceSet: moneyBag("0.00"),
        currentTotalPriceSet: moneyBag("0.00"),
        totalOutstandingSet: moneyBag("0.00"),
        displayFinancialStatus: "REFUNDED",
      }),
      mapped,
    );
    assert.equal(totals.total, "0.00");
    assert.equal(totals.reconciliationFailed, false);
  });

  it("16 JPY and KWD rounding stay currency-aware", () => {
    const jpy = mapCurrentSalesOrderLineItems(
      [
        currentLine({
          originalUnitPriceSet: moneyBag("199", "JPY"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("199", "JPY"),
        }),
      ],
      { currencyCode: "JPY", taxesIncluded: false, currentTotalDiscounts: "0" },
    );
    assert.equal(jpy.lineItems[0]?.amount, "199");
    const kwd = mapCurrentSalesOrderLineItems(
      [
        currentLine({
          originalUnitPriceSet: moneyBag("1.250", "KWD"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("1.250", "KWD"),
        }),
      ],
      { currencyCode: "KWD", taxesIncluded: false, currentTotalDiscounts: "0.000" },
    );
    assert.equal(kwd.lineItems[0]?.amount, "1.250");
  });

  it("fails closed when the displayed breakdown cannot reconcile", () => {
    const mapped = map([currentLine()], false);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentTotalPriceSet: moneyBag("99.00"),
        totalOutstandingSet: moneyBag("99.00"),
      }),
      mapped,
    );
    assert.equal(totals.total, "99.00");
    assert.equal(totals.reconciliationFailed, true);
    assert.match(totals.syncWarning || "", /does not reconcile/);
  });
});

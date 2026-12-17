import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  resolveDocumentDataPolicy,
  resolveFetchDocumentDataPolicy,
  usesCurrentSalesOrderMapping,
} from "../app/document-data-policy.ts";
import {
  formatMoneyAmount,
  multiplyMoneyByQuantity,
} from "../app/money.ts";
import { resolveDisplayedUnitPrice } from "../app/sales-order-document.ts";
import {
  CurrentSalesOrderMappingError,
  mapCurrentSalesOrderLineItems,
  mapCurrentSalesOrderTotals,
} from "../app/sales-order-current-mapper.ts";
import { currentLine, currentOrderTotals, moneyBag } from "./helpers.ts";

function mapLines(
  items: ReturnType<typeof currentLine>[],
  taxesIncluded = false,
  currentTotalDiscounts = "0.00",
) {
  return mapCurrentSalesOrderLineItems(items, {
    currencyCode: "EUR",
    taxesIncluded,
    currentTotalDiscounts,
  });
}

describe("document data policy", () => {
  it("routes current sales orders to the current mapper", () => {
    assert.equal(resolveDocumentDataPolicy("sales-order"), "current-sales-order");
    assert.equal(usesCurrentSalesOrderMapping("current-sales-order"), true);
  });

  it("keeps issued invoices, credit notes, packing slips and returns off the current mapper", () => {
    assert.equal(resolveDocumentDataPolicy("invoice"), "issued-invoice");
    assert.equal(resolveDocumentDataPolicy("draft"), "draft-invoice");
    assert.equal(usesCurrentSalesOrderMapping("draft-invoice"), true);
    assert.equal(resolveDocumentDataPolicy("credit-note"), "credit-note");
    assert.equal(resolveDocumentDataPolicy("packing-slip"), "packing-slip");
    assert.equal(resolveDocumentDataPolicy("return"), "return-document");
    assert.equal(
      usesCurrentSalesOrderMapping(resolveFetchDocumentDataPolicy()),
      false,
    );
    assert.equal(
      usesCurrentSalesOrderMapping(
        resolveFetchDocumentDataPolicy({ asCreditNote: true }),
      ),
      false,
    );
    assert.equal(
      usesCurrentSalesOrderMapping(
        resolveFetchDocumentDataPolicy({ asReturn: true }),
      ),
      false,
    );
  });
});

describe("current sales order line mapping", () => {
  it("01 maps an unedited order from currentQuantity", () => {
    const mapped = mapLines([
      currentLine({
        id: "gid://shopify/LineItem/10",
        quantity: 2,
        currentQuantity: 2,
        originalUnitPriceSet: moneyBag("5.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
      }),
    ]);
    assert.equal(mapped.lineItems.length, 1);
    assert.equal(mapped.lineItems[0]?.quantity, "2,00");
    assert.equal(mapped.lineItems[0]?.rate, "5.00");
    assert.equal(mapped.lineItems[0]?.amount, "10.00");
    assert.equal(mapped.lineItems[0]?.discount, "0.00");
  });

  it("02 maps a quantity decrease from 5 to 1 without inferring a discount", () => {
    const mapped = mapLines([
      currentLine({
        id: "gid://shopify/LineItem/nokia",
        title: "Nokia 105",
        sku: "SRV0147B",
        quantity: 5,
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("12.00"),
        originalTotalSet: moneyBag("60.00"),
        discountedTotalSet: moneyBag("60.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
      }),
    ]);
    const line = mapped.lineItems[0];
    assert.equal(line?.quantity, "1,00");
    assert.equal(line?.rate, "12.00");
    assert.equal(line?.discount, "0.00");
    assert.equal(line?.amount, "12.00");
    const displayed = resolveDisplayedUnitPrice(
      {
        quantity: line!.quantity,
        rate: line!.rate,
        discount: line!.discount,
        amount: line!.amount,
      },
      true,
    );
    assert.equal(displayed.rate, "12,00");
    assert.equal(displayed.compareAtPrice, "");
    assert.notEqual(displayed.rate, "2,40");
  });

  it("03 maps a quantity increase", () => {
    const mapped = mapLines([
      currentLine({
        quantity: 1,
        currentQuantity: 3,
        originalUnitPriceSet: moneyBag("4.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
      }),
    ]);
    assert.equal(mapped.lineItems[0]?.quantity, "3,00");
    assert.equal(mapped.lineItems[0]?.amount, "12.00");
    assert.equal(mapped.currentQuantity, 3);
  });

  it("04 excludes a fully removed line", () => {
    const mapped = mapLines([
      currentLine({
        id: "gid://shopify/LineItem/powerbank",
        title: "Jellico P52 Powerbank",
        sku: "SRV0169-B",
        quantity: 2,
        currentQuantity: 0,
        originalUnitPriceSet: moneyBag("8.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
      }),
    ]);
    assert.equal(mapped.lineItems.length, 0);
    assert.equal(mapped.currentQuantity, 0);
  });

  it("05 includes a newly added product", () => {
    const mapped = mapLines([
      currentLine({
        id: "gid://shopify/LineItem/new",
        title: "Added cable",
        quantity: 2,
        currentQuantity: 2,
        originalUnitPriceSet: moneyBag("3.50"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("7.00"),
      }),
    ]);
    assert.equal(mapped.lineItems[0]?.title, "Added cable");
    assert.equal(mapped.lineItems[0]?.amount, "7.00");
  });

  it("06 maps multiple simultaneous edits", () => {
    const mapped = mapLines([
      currentLine({
        id: "gid://shopify/LineItem/a",
        quantity: 5,
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("12.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
      }),
      currentLine({
        id: "gid://shopify/LineItem/b",
        quantity: 2,
        currentQuantity: 0,
        originalUnitPriceSet: moneyBag("8.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
      }),
      currentLine({
        id: "gid://shopify/LineItem/c",
        quantity: 1,
        currentQuantity: 4,
        originalUnitPriceSet: moneyBag("2.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("8.00"),
      }),
    ]);
    assert.equal(mapped.lineItems.length, 2);
    assert.equal(mapped.currentQuantity, 5);
  });

  it("07 keeps duplicate SKUs as separate Shopify line item IDs", () => {
    const mapped = mapLines([
      currentLine({
        id: "gid://shopify/LineItem/sku-a",
        sku: "DUP-1",
        currentQuantity: 1,
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
      }),
      currentLine({
        id: "gid://shopify/LineItem/sku-b",
        sku: "DUP-1",
        currentQuantity: 2,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("20.00"),
      }),
    ]);
    assert.equal(mapped.lineItems.length, 2);
    assert.equal(mapped.lineItems[0]?.sku, "DUP-1");
    assert.equal(mapped.lineItems[1]?.sku, "DUP-1");
    assert.equal(mapped.currentQuantity, 3);
  });

  it("08 maps a custom line item without a variant", () => {
    const mapped = mapLines([
      currentLine({
        id: "gid://shopify/LineItem/custom",
        title: "Custom engraving",
        sku: "",
        variantSku: "",
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("15.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("15.00"),
      }),
    ]);
    assert.equal(mapped.lineItems[0]?.title, "Custom engraving");
    assert.equal(mapped.lineItems[0]?.sku, "");
  });

  it("09 keeps a free product with a valid zero amount", () => {
    const mapped = mapLines([
      currentLine({
        id: "gid://shopify/LineItem/free",
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("0.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
      }),
    ]);
    assert.equal(mapped.lineItems.length, 1);
    assert.equal(mapped.lineItems[0]?.amount, "0.00");
    assert.equal(mapped.lineItems[0]?.discount, "0.00");
  });

  it("10 maps a genuine product discount", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 2,
        quantity: 2,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("18.00"),
      }),
    ]);
    assert.equal(mapped.lineItems[0]?.discount, "2.00");
    assert.equal(mapped.lineItems[0]?.amount, "18.00");
    const displayed = resolveDisplayedUnitPrice(
      mapped.lineItems[0]!,
      true,
    );
    assert.equal(displayed.rate, "9,00");
    assert.equal(displayed.compareAtPrice, "10,00");
  });

  it("12 compare price stays off when disabled and on for genuine discounts", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("12.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
      }),
    ]);
    const off = resolveDisplayedUnitPrice(mapped.lineItems[0]!, false);
    const on = resolveDisplayedUnitPrice(mapped.lineItems[0]!, true);
    assert.equal(off.compareAtPrice, "");
    assert.equal(on.compareAtPrice, "");
    assert.equal(on.rate, "12,00");
  });

  it("38 rejects missing currentQuantity instead of falling back to historical quantity", () => {
    assert.throws(
      () =>
        mapLines([
          currentLine({
            quantity: 5,
            currentQuantity: undefined,
          }),
        ]),
      (error: unknown) =>
        error instanceof CurrentSalesOrderMappingError &&
        error.code === "missing-current-quantity",
    );
  });

  it("38 rejects a missing current line amount even when historical totals exist", () => {
    assert.throws(
      () =>
        mapLines([
          currentLine({
            priceAfterAllDiscountsBeforeTaxesSet: undefined,
            discountedTotalSet: moneyBag("60.00"),
            originalTotalSet: moneyBag("60.00"),
          }),
        ]),
      (error: unknown) =>
        error instanceof CurrentSalesOrderMappingError &&
        error.code === "missing-current-money",
    );
  });
});

describe("current sales order totals", () => {
  it("11 uses current order-level discounts without double subtraction", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("100.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("90.00"),
      }),
    ]);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalLineItemsQuantity: 1,
        currentSubtotalPriceSet: moneyBag("90.00"),
        currentTotalDiscountsSet: moneyBag("10.00"),
        currentTotalPriceSet: moneyBag("90.00"),
        totalOutstandingSet: moneyBag("90.00"),
      }),
      mapped,
    );
    assert.equal(totals.subtotal, "100.00");
    assert.equal(totals.discount, "10.00");
    assert.equal(totals.total, "90.00");
    assert.equal(totals.syncWarning, undefined);
  });

  it("13 tax-inclusive orders do not invent mixed-basis discounts", () => {
    const mapped = mapLines(
      [
        currentLine({
          currentQuantity: 1,
          originalUnitPriceSet: moneyBag("12.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
        }),
      ],
      true,
    );
    assert.equal(mapped.lineItems[0]?.discount, "0.00");
    assert.equal(mapped.lineItems[0]?.rate, "12.00");
    assert.equal(mapped.taxInclusiveDiscountLimitation, false);
  });

  it("14 tax-exclusive orders keep tax on the order total", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("100.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("100.00"),
      }),
    ]);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalPriceSet: moneyBag("100.00"),
        currentTotalTaxSet: moneyBag("21.00"),
        currentTotalPriceSet: moneyBag("121.00"),
        totalOutstandingSet: moneyBag("121.00"),
      }),
      mapped,
    );
    assert.equal(totals.tax, "21.00");
    assert.equal(totals.total, "121.00");
    assert.equal(totals.syncWarning, undefined);
  });

  it("15 uses current shipping after add, remove or discount", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
      }),
    ]);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentShippingPriceSet: moneyBag("4.50"),
        currentTotalPriceSet: moneyBag("14.50"),
        totalOutstandingSet: moneyBag("14.50"),
      }),
      mapped,
    );
    assert.equal(totals.shippingPrice, "4.50");
    assert.equal(totals.total, "14.50");
  });

  it("16 partial refunds use current quantity and current totals", () => {
    const mapped = mapLines([
      currentLine({
        quantity: 3,
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
      }),
    ]);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalPriceSet: moneyBag("10.00"),
        currentTotalPriceSet: moneyBag("10.00"),
        totalRefundedSet: moneyBag("20.00"),
        totalReceivedSet: moneyBag("30.00"),
        totalOutstandingSet: moneyBag("0.00"),
        displayFinancialStatus: "PARTIALLY_REFUNDED",
      }),
      mapped,
    );
    assert.equal(mapped.lineItems[0]?.quantity, "1,00");
    assert.equal(totals.total, "10.00");
    assert.equal(totals.refundedAmount, "20.00");
  });

  it("17 full refunds keep a valid current total of zero", () => {
    const mapped = mapLines([
      currentLine({
        quantity: 2,
        currentQuantity: 0,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
      }),
    ]);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalLineItemsQuantity: 0,
        currentSubtotalPriceSet: moneyBag("0.00"),
        currentTotalPriceSet: moneyBag("0.00"),
        totalOutstandingSet: moneyBag("0.00"),
        totalReceivedSet: moneyBag("20.00"),
        totalRefundedSet: moneyBag("20.00"),
        displayFinancialStatus: "REFUNDED",
      }),
      mapped,
    );
    assert.equal(mapped.lineItems.length, 0);
    assert.equal(totals.total, "0.00");
    assert.equal(totals.balanceDue, "0.00");
  });

  it("18 uses Shopify outstanding for partial payment", () => {
    const mapped = mapLines([currentLine()]);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        totalReceivedSet: moneyBag("4.00"),
        totalOutstandingSet: moneyBag("6.00"),
        displayFinancialStatus: "PARTIALLY_PAID",
      }),
      mapped,
    );
    assert.equal(totals.paidAmount, "4.00");
    assert.equal(totals.balanceDue, "6.00");
  });

  it("19 cancellation keeps Shopify current money bags", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 0,
        quantity: 1,
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
      }),
    ]);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        cancelledAt: "2026-12-16T00:00:00Z",
        currentSubtotalLineItemsQuantity: 0,
        currentSubtotalPriceSet: moneyBag("0.00"),
        currentTotalPriceSet: moneyBag("0.00"),
        totalOutstandingSet: moneyBag("0.00"),
        displayFinancialStatus: "VOIDED",
      }),
      mapped,
    );
    assert.equal(totals.total, "0.00");
    assert.equal(totals.balanceDue, "0.00");
  });

  it("36 rounds JPY as a zero-decimal currency", () => {
    assert.equal(formatMoneyAmount("199.4", "JPY"), "199");
    assert.equal(multiplyMoneyByQuantity("199", 2, "JPY"), "398");
  });
});

describe("SO-0025 synthetic regression fixture", () => {
  it("40 maps the captured Nokia/Powerbank values plus synthetic remainder lines", () => {
    const remainderQty = 198;
    const remainderAmount = "668.50";
    const syntheticLines = Array.from({ length: 25 }, (_, index) => {
      const qty = index === 24 ? remainderQty - 24 * 8 : 8;
      const unit = index === 24 ? "4.50" : "3.25";
      const amount =
        index === 24
          ? "20.50"
          : formatMoneyAmount(String(qty * 3.25), "EUR") || "0.00";
      return currentLine({
        id: `gid://shopify/LineItem/synthetic-${index + 1}`,
        title: `Synthetic fixture line ${index + 1}`,
        sku: `SYN-${index + 1}`,
        quantity: qty,
        currentQuantity: qty,
        originalUnitPriceSet: moneyBag(unit),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag(amount),
      });
    });

    // Recalculate the last synthetic line so the fixture totals stay exact.
    const first24Amount = syntheticLines
      .slice(0, 24)
      .reduce((sum, line) => sum + Number(line.priceAfterAllDiscountsBeforeTaxesSet.shopMoney.amount), 0);
    const lastAmount = (668.5 - first24Amount).toFixed(2);
    const lastQty = remainderQty - 24 * 8;
    syntheticLines[24] = currentLine({
      id: "gid://shopify/LineItem/synthetic-25",
      title: "Synthetic fixture line 25",
      sku: "SYN-25",
      quantity: lastQty,
      currentQuantity: lastQty,
      originalUnitPriceSet: moneyBag(
        (Number(lastAmount) / lastQty).toFixed(2),
      ),
      priceAfterAllDiscountsBeforeTaxesSet: moneyBag(lastAmount),
    });

    const mapped = mapLines([
      currentLine({
        id: "gid://shopify/LineItem/nokia",
        title: "Nokia 105",
        sku: "SRV0147B",
        quantity: 5,
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("12.00"),
        originalTotalSet: moneyBag("60.00"),
        discountedTotalSet: moneyBag("60.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
      }),
      currentLine({
        id: "gid://shopify/LineItem/powerbank",
        title: "Jellico P52 Powerbank",
        sku: "SRV0169-B",
        quantity: 2,
        currentQuantity: 0,
        originalUnitPriceSet: moneyBag("8.00"),
        originalTotalSet: moneyBag("16.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
      }),
      ...syntheticLines,
    ]);

    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalLineItemsQuantity: 199,
        currentSubtotalPriceSet: moneyBag("680.50"),
        currentTotalDiscountsSet: moneyBag("0.00"),
        currentShippingPriceSet: moneyBag("0.00"),
        currentTotalTaxSet: moneyBag("0.00"),
        currentTotalPriceSet: moneyBag("680.50"),
        totalReceivedSet: moneyBag("0.00"),
        totalOutstandingSet: moneyBag("680.50"),
      }),
      mapped,
    );

    assert.equal(mapped.lineItems.length, 26);
    assert.equal(mapped.currentQuantity, 199);
    assert.equal(totals.subtotal, "680.50");
    assert.equal(totals.shippingPrice, "0.00");
    assert.equal(totals.total, "680.50");
    assert.equal(totals.balanceDue, "680.50");
    const nokia = mapped.lineItems.find((line) => line.sku === "SRV0147B");
    assert.equal(nokia?.quantity, "1,00");
    assert.equal(nokia?.rate, "12.00");
    assert.equal(nokia?.discount, "0.00");
    assert.equal(nokia?.amount, "12.00");
    assert.equal(
      mapped.lineItems.some((line) => line.sku === "SRV0169-B"),
      false,
    );
    void remainderAmount;
  });
});

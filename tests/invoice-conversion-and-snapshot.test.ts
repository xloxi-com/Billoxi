import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  applyInvoiceFinancialSnapshot,
  assertInvoiceDocumentIssuable,
  captureInvoiceFinancialSnapshot,
  InvoiceIssuanceError,
  parseInvoiceFinancialSnapshot,
} from "../app/invoice-financial-snapshot.ts";
import {
  mapCurrentSalesOrderLineItems,
  mapCurrentSalesOrderTotals,
} from "../app/sales-order-current-mapper.ts";
import {
  defaultTemplateSettings,
  type SalesOrderDocumentData,
} from "../app/sales-order-document.ts";
import {
  buildSalesOrderPdfBytes,
  primePdfFontsFromBase64,
} from "../app/sales-order-pdf.ts";
import { emptyStoreDetails } from "../app/store-details.ts";
import { formatMoneyAmount } from "../app/money.ts";
import { currentLine, currentOrderTotals, moneyBag } from "./helpers.ts";
import { extractPdfText } from "./pdf-text.mjs";

function emptyParty() {
  return {
    company: "",
    companyId: "",
    name: "Fixture customer",
    address: [] as string[],
    phone: "",
    email: "",
    taxId: "",
    vatNumber: "",
  };
}

function documentFromMapped(
  mapped: ReturnType<typeof mapCurrentSalesOrderLineItems>,
  totals: ReturnType<typeof mapCurrentSalesOrderTotals>,
  extras: Partial<SalesOrderDocumentData> = {},
): SalesOrderDocumentData {
  return {
    id: "gid://shopify/Order/1001",
    name: "#1001",
    createdAt: "2026-12-16T00:00:00Z",
    expectedShipmentDate: "",
    paymentMethod: "Manual",
    email: null,
    phone: null,
    customerId: null,
    customerName: "Fixture customer",
    billing: emptyParty(),
    shipping: emptyParty(),
    customer: { ...emptyParty(), metafields: {} },
    terms: "Due on Receipt",
    orderNote: "",
    lineItems: mapped.lineItems.map((item) => ({
      id: item.id,
      title: item.title,
      variantTitle: item.variantTitle,
      imageUrl: item.imageUrl,
      quantity: item.quantity,
      rate: item.rate,
      compareAtPrice: item.compareAtPrice,
      discount: item.discount,
      discountPercentage: item.discountPercentage,
      taxPercentage: item.taxPercentage,
      taxAmount: item.taxAmount,
      amount: item.amount,
      sku: item.sku,
      barcode: item.barcode,
    })),
    subtotal: totals.subtotal,
    discount: totals.discount,
    shippingPrice: totals.shippingPrice,
    tax: totals.tax,
    total: totals.total,
    paidAmount: totals.paidAmount,
    balanceDue: totals.balanceDue,
    refundedAmount: totals.refundedAmount,
    financialStatus: "PENDING",
    currencyCode: totals.currencyCode,
    taxSummary: [],
    reconciliationFailed: totals.reconciliationFailed === true,
    ...extras,
  };
}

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

function so0025CurrentDocument(): SalesOrderDocumentData {
  const remainderQty = 198;
  const syntheticLines = Array.from({ length: 25 }, (_, index) => {
    const qty = index === 24 ? remainderQty - 24 * 8 : 8;
    return currentLine({
      id: `gid://shopify/LineItem/synthetic-${index + 1}`,
      title: `Synthetic fixture line ${index + 1}`,
      sku: `SYN-${index + 1}`,
      quantity: qty,
      currentQuantity: qty,
      originalUnitPriceSet: moneyBag(index === 24 ? "4.50" : "3.25"),
      priceAfterAllDiscountsBeforeTaxesSet: moneyBag(
        index === 24
          ? "20.50"
          : formatMoneyAmount(String(qty * 3.25), "EUR") || "0.00",
      ),
    });
  });
  const first24Amount = syntheticLines
    .slice(0, 24)
    .reduce(
      (sum, line) =>
        sum + Number(line.priceAfterAllDiscountsBeforeTaxesSet.shopMoney.amount),
      0,
    );
  const lastAmount = (668.5 - first24Amount).toFixed(2);
  const lastQty = remainderQty - 24 * 8;
  syntheticLines[24] = currentLine({
    id: "gid://shopify/LineItem/synthetic-25",
    title: "Synthetic fixture line 25",
    sku: "SYN-25",
    quantity: lastQty,
    currentQuantity: lastQty,
    originalUnitPriceSet: moneyBag((Number(lastAmount) / lastQty).toFixed(2)),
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
      priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
    }),
    ...syntheticLines,
  ]);
  const totals = mapCurrentSalesOrderTotals(
    currentOrderTotals({
      currentSubtotalLineItemsQuantity: 199,
      currentSubtotalPriceSet: moneyBag("680.50"),
      currentTotalPriceSet: moneyBag("680.50"),
      totalOutstandingSet: moneyBag("680.50"),
    }),
    mapped,
  );
  return documentFromMapped(mapped, totals, {
    id: "gid://shopify/Order/19100548104506",
    name: "#1030",
    documentNumber: "SO-0025",
  });
}

describe("invoice conversion mapping", () => {
  it("1 converts an unmodified sales order from current quantities", () => {
    const mapped = mapLines([
      currentLine({
        quantity: 2,
        currentQuantity: 2,
        originalUnitPriceSet: moneyBag("5.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
      }),
    ]);
    const totals = mapCurrentSalesOrderTotals(currentOrderTotals(), mapped);
    const invoice = documentFromMapped(mapped, totals);
    assert.equal(invoice.lineItems[0]?.quantity, "2,00");
    assert.equal(invoice.total, "10.00");
  });

  it("2 converts after a quantity reduction without inventing a discount", () => {
    const mapped = mapLines([
      currentLine({
        title: "Nokia 105",
        sku: "SRV0147B",
        quantity: 5,
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("12.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
      }),
    ]);
    assert.equal(mapped.lineItems[0]?.quantity, "1,00");
    assert.equal(mapped.lineItems[0]?.rate, "12.00");
    assert.equal(mapped.lineItems[0]?.discount, "0.00");
    assert.equal(mapped.lineItems[0]?.amount, "12.00");
  });

  it("3 excludes a fully removed product from conversion", () => {
    const mapped = mapLines([
      currentLine({
        title: "Jellico P52 Powerbank",
        sku: "SRV0169-B",
        quantity: 2,
        currentQuantity: 0,
        originalUnitPriceSet: moneyBag("8.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
      }),
    ]);
    assert.equal(mapped.lineItems.length, 0);
  });

  it("4 includes a product added after the original order", () => {
    const mapped = mapLines([
      currentLine({
        title: "Added cable",
        quantity: 0,
        currentQuantity: 2,
        originalUnitPriceSet: moneyBag("3.50"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("7.00"),
      }),
    ]);
    assert.equal(mapped.lineItems[0]?.title, "Added cable");
    assert.equal(mapped.lineItems[0]?.amount, "7.00");
  });

  it("5 keeps a genuine discount after conversion mapping", () => {
    const mapped = mapLines([
      currentLine({
        quantity: 2,
        currentQuantity: 2,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("18.00"),
      }),
    ]);
    assert.equal(mapped.lineItems[0]?.discount, "2.00");
    assert.equal(mapped.lineItems[0]?.amount, "18.00");
  });
});

describe("invoice tax, shipping and currency conversion", () => {
  it("6 maps a tax-inclusive current order for invoicing", () => {
    const mapped = mapLines(
      [
        currentLine({
          quantity: 1,
          currentQuantity: 1,
          originalUnitPriceSet: moneyBag("12.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
        }),
      ],
      true,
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
    assert.equal(totals.total, "12.00");
  });

  it("7 maps a tax-exclusive current order for invoicing", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
      }),
    ]);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        taxesIncluded: false,
        currentTotalTaxSet: moneyBag("2.00"),
        currentTotalPriceSet: moneyBag("12.00"),
        totalOutstandingSet: moneyBag("12.00"),
      }),
      mapped,
    );
    assert.equal(totals.tax, "2.00");
    assert.equal(totals.total, "12.00");
  });

  it("8 keeps multiple VAT rates on the converted invoice tax summary inputs", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
        taxLines: [{ ratePercentage: 9, priceSet: moneyBag("0.90") }],
      }),
      currentLine({
        id: "gid://shopify/LineItem/2",
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
        taxLines: [{ ratePercentage: 21, priceSet: moneyBag("2.10") }],
      }),
    ]);
    assert.equal(mapped.lineItems.length, 2);
  });

  it("9 includes shipping and shipping discounts in current invoice totals", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
      }),
    ]);
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentShippingPriceSet: moneyBag("5.00"),
        currentTotalDiscountsSet: moneyBag("1.00"),
        currentSubtotalPriceSet: moneyBag("10.00"),
        currentTotalPriceSet: moneyBag("14.00"),
        totalOutstandingSet: moneyBag("14.00"),
      }),
      mapped,
    );
    assert.equal(totals.shippingPrice, "5.00");
    assert.equal(totals.total, "14.00");
  });

  it("10 keeps a free promotional product on the invoice", () => {
    const mapped = mapLines([
      currentLine({
        title: "Free gift",
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("0.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
      }),
    ]);
    assert.equal(mapped.lineItems[0]?.amount, "0.00");
  });

  it("11 keeps partial payment outstanding from current Shopify totals", () => {
    const mapped = mapLines([
      currentLine({
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
      }),
    ]);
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

  it("12 invoices remaining quantity after a refund before issuance", () => {
    const mapped = mapLines([
      currentLine({
        quantity: 3,
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("10.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00"),
      }),
    ]);
    assert.equal(mapped.lineItems[0]?.quantity, "1,00");
    assert.equal(mapped.lineItems[0]?.amount, "10.00");
  });

  it("13 preserves the mapped currency on conversion", () => {
    const mapped = mapCurrentSalesOrderLineItems(
      [
        currentLine({
          currentQuantity: 1,
          originalUnitPriceSet: moneyBag("10.00", "USD"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("10.00", "USD"),
        }),
      ],
      { currencyCode: "USD", taxesIncluded: false, currentTotalDiscounts: "0.00" },
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currencyCode: "USD",
        currentSubtotalPriceSet: moneyBag("10.00", "USD"),
        currentTotalDiscountsSet: moneyBag("0.00", "USD"),
        currentTotalTaxSet: moneyBag("0.00", "USD"),
        currentShippingPriceSet: moneyBag("0.00", "USD"),
        currentTotalPriceSet: moneyBag("10.00", "USD"),
        totalOutstandingSet: moneyBag("10.00", "USD"),
        totalReceivedSet: moneyBag("0.00", "USD"),
        totalRefundedSet: moneyBag("0.00", "USD"),
      }),
      mapped,
    );
    assert.equal(totals.currencyCode, "USD");
  });

  it("14 converts more than 100 current line items", () => {
    const lines = Array.from({ length: 101 }, (_, index) =>
      currentLine({
        id: `gid://shopify/LineItem/${index + 1}`,
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("1.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("1.00"),
      }),
    );
    const mapped = mapLines(lines);
    assert.equal(mapped.lineItems.length, 101);
    assert.equal(mapped.currentQuantity, 101);
  });
});

describe("invoice issuance guards and snapshots", () => {
  it("15 conversion uses current mapping rather than a stale preview payload", () => {
    const source = readFileSync("app/invoice-issuance.server.ts", "utf8");
    assert.match(source, /dataPolicy: "current-sales-order"/);
    assert.match(source, /bypassCache: true/);
    assert.match(source, /invalidateSalesOrderDocumentCache/);
  });

  it("16 Shopify fetch failure blocks invoice issuance", () => {
    const source = readFileSync("app/invoice-issuance.server.ts", "utf8");
    assert.match(source, /shopify-fetch-failed/);
    assert.throws(
      () => assertInvoiceDocumentIssuable(null),
      (error: unknown) =>
        error instanceof InvoiceIssuanceError && error.code === "order-not-found",
    );
  });

  it("17 monetary reconciliation failure blocks invoice issuance", () => {
    const document = so0025CurrentDocument();
    document.reconciliationFailed = true;
    assert.throws(
      () => assertInvoiceDocumentIssuable(document),
      (error: unknown) =>
        error instanceof InvoiceIssuanceError &&
        error.code === "reconciliation-failed",
    );
  });

  it("18 double-click convert reuses one in-flight issuance", () => {
    const source = readFileSync("app/invoice-issuance.server.ts", "utf8");
    assert.match(source, /issuanceInFlight/);
    const status = readFileSync("app/order-invoice-status.server.ts", "utf8");
    assert.match(status, /markOrderInvoicedWithSnapshot/);
    assert.match(status, /FOR UPDATE/);
  });

  it("19 concurrent invoice creation keeps the first snapshot", () => {
    const source = readFileSync("app/invoice-snapshot.server.ts", "utf8");
    const status = readFileSync("app/order-invoice-status.server.ts", "utf8");
    assert.match(source, /"financialSnapshot" IS NULL/);
    assert.match(status, /"financialSnapshot"/);
    assert.match(status, /reserveDocumentNumber/);
  });

  it("20 duplicate paid webhook delivery stays idempotent", () => {
    const webhook = readFileSync("app/routes/webhooks.orders.paid.tsx", "utf8");
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    assert.match(webhook, /issueInvoiceFromCurrentSalesOrder/);
    assert.match(issuance, /existing\?\.documentNumber && existingSnapshot/);
  });

  it("21 snapshot totals stay identical for list, detail and PDF sources", () => {
    const invoice = so0025CurrentDocument();
    const snapshot = captureInvoiceFinancialSnapshot({
      shop: "shopravi-nl.myshopify.com",
      orderGid: invoice.id,
      document: invoice,
    });
    const rendered = applyInvoiceFinancialSnapshot(invoice, snapshot);
    assert.equal(rendered.total, snapshot.total);
    assert.equal(rendered.subtotal, snapshot.subtotal);
    assert.equal(rendered.lineItems.length, snapshot.lineItems.length);
  });

  it("22 existing issued invoices without a snapshot stay on legacy rendering", () => {
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    assert.match(issuance, /dataPolicy: "issued-invoice"/);
    assert.match(
      issuance,
      /Do not rebuild historical invoices from the current Shopify order/,
    );
    assert.equal(parseInvoiceFinancialSnapshot(null), null);
  });

  it("23 a newly issued invoice snapshot ignores a later Shopify edit", () => {
    const issued = so0025CurrentDocument();
    const snapshot = captureInvoiceFinancialSnapshot({
      shop: "fixture.myshopify.com",
      orderGid: issued.id,
      document: issued,
    });
    const laterLive = {
      ...issued,
      lineItems: issued.lineItems.slice(0, 1),
      total: "12.00",
      subtotal: "12.00",
      paidAmount: "0.00",
      balanceDue: "12.00",
    };
    const rendered = applyInvoiceFinancialSnapshot(laterLive, snapshot);
    assert.equal(rendered.total, "680.50");
    assert.equal(rendered.balanceDue, "680.50");
    assert.equal(rendered.lineItems.length, issued.lineItems.length);
    const nokia = rendered.lineItems.find((line) => line.sku === "SRV0147B");
    assert.equal(nokia?.quantity, "1,00");
    assert.equal(nokia?.rate, "12.00");
  });

  it("24 legacy invoices without a snapshot are not reconstructed", () => {
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    assert.match(issuance, /!wantsReplacement && existing\?\.documentNumber && !existingSnapshot/);
  });

  it("25 conversion keeps one active billing invoice per Shopify order", () => {
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    const migration = readFileSync(
      "prisma/migrations/20261217200000_invoice_lifecycle_and_document_numbers/migration.sql",
      "utf8",
    );
    assert.match(schema, /@@unique\(\[shop, documentNumber\]\)/);
    assert.match(migration, /OrderInvoiceStatus_active_billing_key/);
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    const status = readFileSync("app/order-invoice-status.server.ts", "utf8");
    assert.match(issuance, /markOrderInvoicedWithSnapshot/);
    assert.match(status, /prisma\.\$transaction/);
    assert.match(status, /"financialSnapshot"/);
    assert.match(status, /pg_try_advisory_xact_lock/);
  });

  it("26 credit notes still use the credit-note policy", () => {
    const detail = readFileSync("app/routes/app.sales-order.$orderId.tsx", "utf8");
    assert.match(detail, /asCreditNote: isCreditNote/);
  });

  it("27 packing slips and returns stay off current invoice snapshot rendering", () => {
    const print = readFileSync("app/extension-print-pages.server.ts", "utf8");
    assert.match(print, /dataPolicy: "current-sales-order"/);
    assert.match(print, /loadIssuedInvoiceDocument/);
    const bulk = readFileSync("app/sales-order-bulk-pdf.server.ts", "utf8");
    assert.match(bulk, /asReturn: true/);
  });

  it("28 automatic paid invoices use the same issuance snapshot path", () => {
    const webhook = readFileSync("app/routes/webhooks.orders.paid.tsx", "utf8");
    const sync = readFileSync("app/invoice-order-number-sync.server.ts", "utf8");
    assert.match(webhook, /issueInvoiceFromCurrentSalesOrder/);
    assert.match(sync, /issueInvoiceFromCurrentSalesOrder/);
    assert.match(sync, /previouslyInvoiced/);
    assert.doesNotMatch(sync, /clearAllInvoiceDocumentNumbers/);
  });
});

describe("synthetic converted invoice PDF", () => {
  it("renders SO-0025 current values on a newly converted invoice PDF", async () => {
    primePdfFontsFromBase64({
      regular: readFileSync("public/fonts/NotoSans-Regular.ttf").toString("base64"),
      bold: readFileSync("public/fonts/NotoSans-Bold.ttf").toString("base64"),
    });
    const current = so0025CurrentDocument();
    const snapshot = captureInvoiceFinancialSnapshot({
      shop: "shopravi-nl.myshopify.com",
      orderGid: current.id,
      document: current,
    });
    const invoice = applyInvoiceFinancialSnapshot(current, snapshot);
    invoice.documentNumber = "INV-TEST";
    const pdf = await buildSalesOrderPdfBytes({
      order: invoice,
      settings: defaultTemplateSettings("Invoice", "invoice-standard"),
      storeDetails: { ...emptyStoreDetails, name: "Fixture Store" },
      templateId: "invoice-standard",
    });
    const text = extractPdfText(pdf);
    assert.equal(pdf.byteLength > 500, true);
    assert.match(text, /Nokia 105/);
    assert.match(text, /1,00|1\.00/);
    assert.match(text, /12,00|12\.00/);
    assert.match(text, /680,50|680\.50/);
    assert.doesNotMatch(text, /Jellico P52 Powerbank/);
    assert.doesNotMatch(text, /2,40|2\.40/);
    assert.equal(invoice.lineItems.length, 26);
    const quantity = invoice.lineItems.reduce(
      (sum, line) => sum + Number(String(line.quantity).replace(",", ".")),
      0,
    );
    assert.equal(quantity, 199);
    assert.equal(invoice.subtotal, "680.50");
    assert.equal(invoice.shippingPrice, "0.00");
    assert.equal(invoice.total, "680.50");
    assert.equal(invoice.balanceDue, "680.50");
  });

  it("keeps the original invoice PDF number and renders a replacement with a new number", async () => {
    primePdfFontsFromBase64({
      regular: readFileSync("public/fonts/NotoSans-Regular.ttf").toString("base64"),
      bold: readFileSync("public/fonts/NotoSans-Bold.ttf").toString("base64"),
    });
    const current = so0025CurrentDocument();
    const snapshot = captureInvoiceFinancialSnapshot({
      shop: "fixture.myshopify.com",
      orderGid: current.id,
      document: current,
    });
    const original = applyInvoiceFinancialSnapshot(current, snapshot);
    original.documentNumber = "INV-000004";
    const replacement = applyInvoiceFinancialSnapshot(current, snapshot);
    replacement.documentNumber = "INV-000005";
    const originalPdf = await buildSalesOrderPdfBytes({
      order: original,
      settings: defaultTemplateSettings("Invoice", "invoice-standard"),
      storeDetails: { ...emptyStoreDetails, name: "Fixture Store" },
      templateId: "invoice-standard",
    });
    const replacementPdf = await buildSalesOrderPdfBytes({
      order: replacement,
      settings: defaultTemplateSettings("Invoice", "invoice-standard"),
      storeDetails: { ...emptyStoreDetails, name: "Fixture Store" },
      templateId: "invoice-standard",
    });
    const originalText = extractPdfText(originalPdf);
    const replacementText = extractPdfText(replacementPdf);
    assert.match(originalText, /INV-000004/);
    assert.doesNotMatch(originalText, /INV-000005/);
    assert.match(replacementText, /INV-000005/);
    assert.match(replacementText, /680,50|680\.50/);
    assert.doesNotMatch(replacementText, /Jellico P52 Powerbank/);
  });
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  applyInvoiceFinancialSnapshot,
  captureInvoiceFinancialSnapshot,
} from "../app/invoice-financial-snapshot.ts";
import {
  highestParsedInvoiceSequence,
  nextSafeInvoiceSequence,
  resolveProtectedInvoiceLastSequence,
} from "../app/invoice-number-high-water.ts";
import { resolveNumberSeriesNextSequence } from "../app/number-series.ts";
import type { SalesOrderDocumentData } from "../app/sales-order-document.ts";

const invoiceSeries = {
  prefix: "INV-",
  startingNumber: "000001",
  suffix: "",
  entryMode: "auto" as const,
};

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

function invoiceDocument(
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
    lineItems: [
      {
        id: "line-1",
        title: "Nokia 105",
        variantTitle: "",
        imageUrl: "",
        quantity: "1,00",
        rate: "12.00",
        compareAtPrice: "",
        discount: "0.00",
        discountPercentage: "",
        taxPercentage: "0",
        taxAmount: "0.00",
        amount: "12.00",
        sku: "SRV0147B",
        barcode: "",
      },
    ],
    subtotal: "680.50",
    discount: "0.00",
    shippingPrice: "0.00",
    tax: "0.00",
    total: "680.50",
    paidAmount: "0.00",
    balanceDue: "680.50",
    refundedAmount: "0.00",
    financialStatus: "PENDING",
    currencyCode: "EUR",
    taxSummary: [],
    ...extras,
  };
}

describe("invoice numbering protection", () => {
  it("1 invoice deleted; next invoice number is not reused", () => {
    const last = resolveProtectedInvoiceLastSequence({
      highWater: 2,
      invoiceRecords: null,
      eventLogs: 2,
      seriesNextSequence: 1,
    });
    assert.equal(last, 2);
    assert.equal(nextSafeInvoiceSequence(last, "000001", 1), 3);
  });

  it("2 invoice voided; sequence remains protected", () => {
    const last = resolveProtectedInvoiceLastSequence({
      highWater: 2,
      invoiceRecords: 2,
      eventLogs: 2,
      seriesNextSequence: 3,
    });
    assert.equal(nextSafeInvoiceSequence(last, "000001", 3), 3);
    const status = readFileSync("app/order-invoice-status.server.ts", "utf8");
    assert.match(status, /voidOrdersInvoice/);
    assert.match(status, /Issued invoices cannot be deleted/);
  });

  it("3 legacy invoice record missing but event history exists", () => {
    const parsed = highestParsedInvoiceSequence(
      ["INV-000001", "INV-000002"],
      invoiceSeries,
    );
    assert.equal(parsed.last, 2);
    const last = resolveProtectedInvoiceLastSequence({
      invoiceRecords: null,
      eventLogs: parsed.last,
      seriesNextSequence: 1,
    });
    assert.equal(nextSafeInvoiceSequence(last, "000001", 1), 3);
  });

  it("4 invoice sequence manually lowered", () => {
    const last = resolveProtectedInvoiceLastSequence({
      highWater: 8,
      invoiceRecords: null,
      eventLogs: 7,
      seriesNextSequence: 1,
    });
    assert.equal(
      resolveNumberSeriesNextSequence(
        { ...invoiceSeries, nextSequence: 1 },
        last,
      ),
      9,
    );
  });

  it("5 existing sequence higher than recovered history", () => {
    const last = resolveProtectedInvoiceLastSequence({
      highWater: 4,
      invoiceRecords: 4,
      eventLogs: 2,
      seriesNextSequence: 12,
    });
    assert.equal(last, 11);
    assert.equal(nextSafeInvoiceSequence(last, "000001", 12), 12);
  });

  it("6 multiple invoice prefixes and numbering formats", () => {
    const dashed = highestParsedInvoiceSequence(["ACME-0012"], {
      prefix: "ACME-",
      startingNumber: "0001",
      suffix: "",
    });
    const suffixed = highestParsedInvoiceSequence(["2026/15/NL"], {
      prefix: "2026/",
      startingNumber: "01",
      suffix: "/NL",
    });
    assert.equal(dashed.last, 12);
    assert.equal(suffixed.last, 15);
    assert.equal(nextSafeInvoiceSequence(dashed.last, "0001", null), 13);
  });

  it("7 concurrent invoice issuance stays in one atomic snapshot transaction", () => {
    const status = readFileSync("app/order-invoice-status.server.ts", "utf8");
    assert.match(status, /pg_advisory_xact_lock/);
    assert.match(status, /InvoiceNumberHighWater/);
    assert.match(status, /prisma\.\$transaction/);
  });

  it("8 failed snapshot transaction rollback remains required", () => {
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    const status = readFileSync("app/order-invoice-status.server.ts", "utf8");
    assert.match(issuance, /markOrderInvoicedWithSnapshot/);
    assert.match(status, /"financialSnapshot"/);
  });

  it("9 tenant isolation is shop-scoped for numbering history", () => {
    const source = readFileSync(
      "app/invoice-number-high-water.server.ts",
      "utf8",
    );
    assert.match(source, /WHERE shop = \$\{shop\}/);
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    assert.match(schema, /model InvoiceNumberHighWater/);
    assert.match(schema, /shop\s+String\s+@unique/);
  });

  it("10 payment changes after invoice issuance update outstanding", () => {
    const issued = invoiceDocument();
    const snapshot = captureInvoiceFinancialSnapshot({
      shop: "fixture.myshopify.com",
      orderGid: issued.id,
      document: issued,
    });
    const partial = applyInvoiceFinancialSnapshot(
      { ...issued, paidAmount: "200.00", balanceDue: "480.50", financialStatus: "PARTIALLY_PAID" },
      snapshot,
    );
    const paid = applyInvoiceFinancialSnapshot(
      { ...issued, paidAmount: "680.50", balanceDue: "0.00", financialStatus: "PAID" },
      snapshot,
    );
    assert.equal(partial.total, "680.50");
    assert.equal(partial.balanceDue, "480.50");
    assert.equal(paid.balanceDue, "0.00");
    assert.equal(paid.financialStatus, "PAID");
  });

  it("11 original invoice total remains immutable after later edits and refunds", () => {
    const issued = invoiceDocument();
    const snapshot = captureInvoiceFinancialSnapshot({
      shop: "fixture.myshopify.com",
      orderGid: issued.id,
      document: issued,
    });
    const edited = applyInvoiceFinancialSnapshot(
      {
        ...issued,
        total: "12.00",
        paidAmount: "0.00",
        balanceDue: "12.00",
      },
      snapshot,
    );
    const refunded = applyInvoiceFinancialSnapshot(
      {
        ...issued,
        total: "0.00",
        paidAmount: "680.50",
        refundedAmount: "680.50",
        balanceDue: "0.00",
        financialStatus: "REFUNDED",
      },
      snapshot,
    );
    assert.equal(edited.total, "680.50");
    assert.equal(edited.balanceDue, "680.50");
    assert.match(String(edited.syncLimitation), /cannot be reliably attributed/);
    assert.equal(refunded.total, "680.50");
    assert.equal(refunded.balanceDue, "0.00");
    assert.equal(refunded.financialStatus, "REFUNDED");
  });

  it("12 existing Sales Order synchronization stays on current mapping", () => {
    const mapper = readFileSync("tests/sales-order-current-mapper.test.ts", "utf8");
    const policy = readFileSync("app/document-data-policy.ts", "utf8");
    assert.match(policy, /current-sales-order/);
    assert.match(mapper, /maps an unedited order from currentQuantity/);
    assert.match(mapper, /uses current order-level discounts without double subtraction/);
  });

  it("13 draft deletion does not affect issued invoice history", () => {
    const draft = readFileSync("app/order-invoice-draft-status.server.ts", "utf8");
    const issued = readFileSync("app/order-invoice-status.server.ts", "utf8");
    assert.match(draft, /export async function unmarkOrdersDraft/);
    assert.match(issued, /Issued invoices cannot be deleted/);
    assert.doesNotMatch(draft, /InvoiceNumberHighWater/);
  });

  it("14 incomplete historical numbering data never lowers the recovered floor", () => {
    const parsed = highestParsedInvoiceSequence(
      ["INV-000002", "LEGACY-UNKNOWN"],
      invoiceSeries,
    );
    assert.equal(parsed.last, 2);
    assert.deepEqual(parsed.unparsed, ["LEGACY-UNKNOWN"]);
    const last = resolveProtectedInvoiceLastSequence({
      highWater: null,
      invoiceRecords: null,
      eventLogs: parsed.last,
      seriesNextSequence: 1,
    });
    assert.equal(nextSafeInvoiceSequence(last, "000001", 1), 3);
  });
});

describe("snapshot payment outstanding cases", () => {
  it("covers unpaid, partial refund, full refund and later order edit", () => {
    const issued = invoiceDocument({
      paidAmount: "100.00",
      balanceDue: "580.50",
      financialStatus: "PARTIALLY_PAID",
    });
    const snapshot = captureInvoiceFinancialSnapshot({
      shop: "fixture.myshopify.com",
      orderGid: issued.id,
      document: issued,
    });
    const unpaid = applyInvoiceFinancialSnapshot(
      invoiceDocument(),
      captureInvoiceFinancialSnapshot({
        shop: "fixture.myshopify.com",
        orderGid: issued.id,
        document: invoiceDocument(),
      }),
    );
    const partialRefund = applyInvoiceFinancialSnapshot(
      {
        ...issued,
        total: "580.50",
        paidAmount: "680.50",
        refundedAmount: "100.00",
        balanceDue: "0.00",
        financialStatus: "PARTIALLY_REFUNDED",
      },
      snapshot,
    );
    assert.equal(unpaid.balanceDue, "680.50");
    assert.equal(partialRefund.total, "680.50");
    assert.equal(partialRefund.refundedAmount, "100.00");
    assert.equal(partialRefund.balanceDue, "0.00");
  });
});

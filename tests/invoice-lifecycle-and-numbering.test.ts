import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  nextSafeInvoiceSequence,
  resolveProtectedInvoiceLastSequence,
} from "../app/invoice-number-high-water.ts";
import {
  rejectSequenceBelowFloor,
  seriesKeyFromEntry,
} from "../app/transaction-number.ts";
import { formatNumberSeriesValue } from "../app/number-series.ts";

const invoiceSeries = {
  prefix: "INV-",
  startingNumber: "000001",
  suffix: "",
};

describe("invoice lifecycle and continuous numbering fixtures", () => {
  it("CASE A-D keep the next number after remove or void", () => {
    const last = resolveProtectedInvoiceLastSequence({
      highWater: 4,
      invoiceRecords: 4,
      eventLogs: 4,
      seriesNextSequence: 5,
    });
    assert.equal(nextSafeInvoiceSequence(last, "000001", 5), 5);
  });

  it("CASE E replacement uses the next unused number", () => {
    const last = resolveProtectedInvoiceLastSequence({
      highWater: 4,
      invoiceRecords: 4,
      eventLogs: 3,
      seriesNextSequence: 5,
    });
    assert.equal(nextSafeInvoiceSequence(last, "000001", 5), 5);
    assert.equal(nextSafeInvoiceSequence(5, "000001", 6), 6);
  });

  it("CASE F delete keeps the original reservation and the protected next number", () => {
    assert.equal(formatNumberSeriesValue(invoiceSeries, 4), "INV-000004");
    assert.equal(nextSafeInvoiceSequence(5, "000001", 6), 6);
    const lifecycle = readFileSync("app/invoice-lifecycle.server.ts", "utf8");
    assert.match(lifecycle, /"lifecycleStatus" = 'deleted'/);
    assert.doesNotMatch(lifecycle, /DELETE FROM "DocumentNumberReservation"/);
  });

  it("rejects lowering a sequence below the protected floor", () => {
    const error = rejectSequenceBelowFloor({
      requested: 1,
      lastAllocated: 4,
      documentNumberFor: (sequence) => formatNumberSeriesValue(invoiceSeries, sequence),
    });
    assert.match(String(error), /already used/);
    assert.equal(
      rejectSequenceBelowFloor({
        requested: 8,
        lastAllocated: 4,
        documentNumberFor: (sequence) =>
          formatNumberSeriesValue(invoiceSeries, sequence),
      }),
      null,
    );
  });

  it("prefix history is keyed separately and does not rewrite issued numbers", () => {
    assert.notEqual(
      seriesKeyFromEntry({ prefix: "INV-", suffix: "" }),
      seriesKeyFromEntry({ prefix: "BILL-", suffix: "" }),
    );
    const settings = readFileSync("app/routes/app.settings.tsx", "utf8");
    assert.match(settings, /Last allocated/);
    assert.match(settings, /Next number/);
    assert.match(settings, /Padding/);
    assert.match(settings, /validateSeriesSettingsAgainstFloor/);
    const draftReset = readFileSync("app/draft-order-number-sync.server.ts", "utf8");
    const returnReset = readFileSync("app/return-order-number-sync.server.ts", "utf8");
    const salesReset = readFileSync("app/sales-order-number-sync.server.ts", "utf8");
    assert.match(draftReset, /persistRecoveredDocumentFloor/);
    assert.match(returnReset, /persistRecoveredDocumentFloor/);
    assert.match(salesReset, /persistRecoveredDocumentFloor/);
  });

  it("delete permanently removes eligible invoices and keeps issued invoices protected", () => {
    const status = readFileSync("app/order-invoice-status.server.ts", "utf8");
    const lifecycle = readFileSync("app/invoice-lifecycle.server.ts", "utf8");
    const list = readFileSync("app/routes/app.sales-order._index.tsx", "utf8");
    const views = readFileSync("app/sales-orders.ts", "utf8");
    assert.match(status, /deleteInvoicesForOrders/);
    assert.match(lifecycle, /DELETE FROM "OrderInvoiceStatus"/);
    assert.match(lifecycle, /ISSUED_INVOICE_DELETE_BLOCKED/);
    assert.match(list, /Invoice deleted/);
    assert.doesNotMatch(list, /restore-invoice/);
    assert.doesNotMatch(list, /Archive \/ Remove from List/);
    assert.doesNotMatch(views, /id: "archived"/);
    assert.match(views, /id: "refunded"/);
  });

  it("replacement issuance is explicit and webhooks do not auto-reinvoice", () => {
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    const webhook = readFileSync("app/routes/webhooks.orders.paid.tsx", "utf8");
    const convert = readFileSync("app/routes/app.sales-order.$orderId.tsx", "utf8");
    assert.match(issuance, /allowReplacement/);
    assert.match(issuance, /resolveInvoiceLinkTarget/);
    assert.doesNotMatch(issuance, /pickCurrentInvoice/);
    assert.doesNotMatch(webhook, /allowReplacement:\s*true/);
    assert.match(webhook, /automatic:\s*true/);
    assert.match(convert, /allowReplacement: true/);
    assert.match(issuance, /orderHasDeletedInvoiceHistory/);
  });

  it("central engine is the numbering source for supported document types", () => {
    const engine = readFileSync("app/transaction-number.server.ts", "utf8");
    assert.match(engine, /DocumentNumberReservation/);
    assert.match(engine, /pg_try_advisory_xact_lock/);
    const invoiceSync = readFileSync(
      "app/invoice-order-number-sync.server.ts",
      "utf8",
    );
    assert.doesNotMatch(invoiceSync, /clearAllInvoiceDocumentNumbers/);
    assert.match(invoiceSync, /issueInvoiceFromCurrentSalesOrder/);
    assert.match(invoiceSync, /ensureInvoiceDocumentNumbers/);
    for (const type of [
      "sales-order",
      "invoice",
      "draft",
      "return",
      "credit-note",
      "packing-slip",
    ]) {
      assert.match(engine, new RegExp(type));
    }
  });
});

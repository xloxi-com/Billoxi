import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { resolveDisplayedUnitPrice } from "../app/sales-order-document.ts";
import {
  resolveFetchDocumentDataPolicy,
  usesCurrentSalesOrderMapping,
} from "../app/document-data-policy.ts";

const issuedInvoiceLine = {
  quantity: "2,00",
  rate: "10.00",
  discount: "2.00",
  amount: "18.00",
};

const issuedUndiscountedLine = {
  quantity: "5,00",
  rate: "12.00",
  discount: "0.00",
  amount: "60.00",
};

describe("issued document display regression", () => {
  it("keeps genuine issued-invoice compare pricing", () => {
    const displayed = resolveDisplayedUnitPrice(issuedInvoiceLine, true);
    assert.equal(displayed.rate, "9,00");
    assert.equal(displayed.compareAtPrice, "10,00");
  });

  it("does not invent compare pricing for undiscounted issued lines", () => {
    const displayed = resolveDisplayedUnitPrice(issuedUndiscountedLine, true);
    assert.equal(displayed.rate, "12,00");
    assert.equal(displayed.compareAtPrice, "");
  });

  it("does not treat unknown current discounts as compare-price discounts", () => {
    const displayed = resolveDisplayedUnitPrice(
      {
        quantity: "1,00",
        rate: "12.00",
        discount: "",
        amount: "8.00",
        discountUnknown: true,
      },
      true,
    );
    assert.equal(displayed.rate, "12,00");
    assert.equal(displayed.compareAtPrice, "");
  });
});

describe("current Sales Order entry points", () => {
  it("requires current-sales-order policy on every current Sales Order fetch", () => {
    const detail = readFileSync("app/routes/app.sales-order.$orderId.tsx", "utf8");
    const exp = readFileSync("app/routes/app.sales-order.export.$orderId.tsx", "utf8");
    const bulk = readFileSync("app/sales-order-bulk-pdf.server.ts", "utf8");
    const list = readFileSync("app/routes/app.sales-order._index.tsx", "utf8");
    const invoice = readFileSync("app/routes/app.invoice._index.tsx", "utf8");
    const convertDetail = readFileSync(
      "app/routes/app.sales-order.$orderId.tsx",
      "utf8",
    );
    const paidWebhook = readFileSync("app/routes/webhooks.orders.paid.tsx", "utf8");
    const extensionConvert = readFileSync(
      "app/routes/extension-document-convert.tsx",
      "utf8",
    );
    const invoiceExport = readFileSync(
      "app/routes/app.sales-order.export.$orderId.tsx",
      "utf8",
    );
    const invoicePrint = readFileSync("app/extension-print-pages.server.ts", "utf8");
    const invoiceBulk = readFileSync("app/sales-order-bulk-pdf.server.ts", "utf8");
    const extensionDownload = readFileSync(
      "app/routes/extension-dom-download.tsx",
      "utf8",
    );
    const extensionAction = readFileSync(
      "extensions/download-sales-order-action/src/Action.jsx",
      "utf8",
    );

    assert.match(detail, /dataPolicy: resolveDocumentDataPolicy\(documentMode\)/);
    assert.match(exp, /dataPolicy: "current-sales-order"/);
    assert.match(bulk, /dataPolicy: "current-sales-order"/);
    assert.match(list, /totalsPolicy: "current"/);
    assert.match(invoice, /totalsPolicy: "original"/);
    assert.match(invoice, /overlayInvoiceSnapshotListTotals/);
    const snapshot = readFileSync("app/invoice-snapshot.server.ts", "utf8");
    assert.doesNotMatch(snapshot, /AND "archivedAt" IS NULL/);
    assert.match(convertDetail, /issueInvoiceFromCurrentSalesOrder/);
    assert.match(convertDetail, /loadIssuedInvoiceDocument/);
    assert.match(paidWebhook, /issueInvoiceFromCurrentSalesOrder/);
    assert.match(extensionConvert, /issueInvoiceFromCurrentSalesOrder/);
    assert.match(invoiceExport, /loadIssuedInvoiceDocument/);
    assert.match(invoicePrint, /loadIssuedInvoiceDocument/);
    assert.match(invoiceBulk, /loadIssuedInvoiceDocument/);
    assert.doesNotMatch(convertDetail, /markOrderInvoiced\(/);
    assert.doesNotMatch(paidWebhook, /markOrderInvoiced\(/);
    assert.match(detail, /return defaultShouldRevalidate;/);
    assert.match(list, /useCurrentSalesOrderRefresh/);
    assert.match(detail, /pendingFreshDocumentActionRef/);
    assert.match(detail, /revalidator\.revalidate\(\)/);
    assert.match(detail, /shopify\.toast\.show\(t\("sync\.failed"\)/);
    assert.match(
      extensionDownload,
      /ticketId && documentKind !== "sales-order"/,
    );
    assert.match(extensionAction, /Tap to download the sales order PDF/);
    assert.match(extensionAction, /\/extension-document-pdf\?\$\{qs\}/);
    assert.equal(
      (extensionAction.match(/\/extension-document-pdf\?\$\{qs\}/g) || [])
        .length >= 2,
      true,
    );

    assert.equal(
      usesCurrentSalesOrderMapping(
        resolveFetchDocumentDataPolicy({ dataPolicy: "issued-invoice" }),
      ),
      false,
    );
    assert.equal(
      (exp.match(/fetchSalesOrderDocument\(/g) || []).length >= 3,
      true,
    );
    assert.match(exp, /loadIssuedInvoiceDocument/);
    assert.match(exp, /loadIssuedCreditNoteDocument/);
    assert.match(
      exp,
      /fetchSalesOrderDocument\(admin, orderGid, \{ shop: session.shop \}\)/,
    );
  });
});

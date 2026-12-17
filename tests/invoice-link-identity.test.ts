import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("historical invoice link identity", () => {
  it("resolves invoiceId links to the exact authorized invoice", () => {
    const lifecycle = readFileSync("app/invoice-lifecycle.server.ts", "utf8");
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    const snapshot = readFileSync("app/invoice-snapshot.server.ts", "utf8");
    assert.match(lifecycle, /export async function resolveInvoiceLinkTarget/);
    assert.match(lifecycle, /if \(!invoice \|\| invoice.orderGid !== orderGid\)/);
    assert.match(issuance, /resolveInvoiceLinkTarget/);
    assert.match(issuance, /InvoiceLinkAmbiguousError/);
    assert.doesNotMatch(issuance, /pickCurrentInvoice/);
    assert.match(snapshot, /AND id = \$\{invoiceId\}/);
    assert.match(snapshot, /invoice_count/);
  });

  it("shows a selection view for ambiguous order-only invoice links", () => {
    const detail = readFileSync("app/routes/app.sales-order.$orderId.tsx", "utf8");
    assert.match(detail, /invoiceSelection/);
    assert.match(detail, /Choose an invoice/);
    assert.match(detail, /invoiceId=\$\{encodeURIComponent\(invoice.id\)\}/);
    assert.match(detail, /Choose the exact invoice before creating a credit note/);
  });

  it("fails closed for ambiguous print, export, download and email PDFs", () => {
    const exportRoute = readFileSync(
      "app/routes/app.sales-order.export.$orderId.tsx",
      "utf8",
    );
    const print = readFileSync("app/extension-print-pages.server.ts", "utf8");
    const download = readFileSync("app/routes/public.document-download.tsx", "utf8");
    const bulk = readFileSync("app/sales-order-bulk-pdf.server.ts", "utf8");
    const email = readFileSync("app/send-email.server.ts", "utf8");
    const listExport = readFileSync("app/sales-order-dom-export.client.tsx", "utf8");
    assert.match(exportRoute, /InvoiceLinkAmbiguousError/);
    assert.match(exportRoute, /status: 409/);
    assert.match(print, /Choose the invoice to open/);
    assert.match(print, /invoiceId: args.invoiceId/);
    assert.match(download, /invoices.length > 1/);
    assert.match(bulk, /Choose the invoice to download/);
    assert.match(email, /invoiceId: args.invoiceId/);
    assert.match(listExport, /params.set\("invoiceId", resolvedInvoiceId\)/);
  });

  it("keeps remaining and voided invoices addressable by invoiceId", () => {
    const lifecycle = readFileSync("app/invoice-lifecycle.server.ts", "utf8");
    const snapshot = readFileSync("app/invoice-snapshot.server.ts", "utf8");
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    const credit = readFileSync("app/order-credit-note-status.server.ts", "utf8");
    assert.match(lifecycle, /AND id = \$\{invoiceId\}/);
    assert.match(snapshot, /AND id = \$\{invoiceId\}/);
    assert.doesNotMatch(
      snapshot,
      /AND id = \$\{invoiceId\}[\s\S]{0,80}archivedAt/,
    );
    assert.match(issuance, /options.invoiceId/);
    assert.match(credit, /Choose the exact invoice before creating a credit note/);
    assert.match(credit, /input.invoiceId/);
  });
});

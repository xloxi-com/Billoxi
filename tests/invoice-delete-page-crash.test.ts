import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { embeddedAppPath } from "../app/embedded-path.ts";

describe("invoice delete page crash and embedded navigation", () => {
  it("keeps Shopify embed params on in-app redirects", () => {
    const request = new Request(
      "https://billoxi-app.xloxi.com/app/invoice/7458946449722?shop=shopravi-nl.myshopify.com&host=abc&embedded=1&id_token=tok&invoiceId=gone",
    );
    assert.equal(
      embeddedAppPath(request, "/app/invoice"),
      "/app/invoice?shop=shopravi-nl.myshopify.com&host=abc&embedded=1&id_token=tok",
    );
  });

  it("redirects a missing invoice detail to the invoice list instead of 404", () => {
    const detail = readFileSync("app/routes/app.sales-order.$orderId.tsx", "utf8");
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    const invoiceRoute = readFileSync("app/routes/app.invoice.$orderId.tsx", "utf8");
    assert.match(issuance, /resolution.status === "missing"/);
    assert.match(detail, /if \(!order\) \{\s*if \(isInvoice\) \{\s*throw redirect\(embeddedAppPath\(request, "\/app\/invoice"\)\)/);
    assert.match(invoiceRoute, /app.sales-order.\$orderId/);
    assert.doesNotMatch(
      detail,
      /if \(!order\) \{\s*throw new Response\("Order not found", \{ status: 404 \}\);\s*\}/,
    );
  });

  it("keeps list delete on the invoice list and sends invoice identities", () => {
    const list = readFileSync("app/routes/app.sales-order._index.tsx", "utf8");
    assert.match(list, /formData.append\("invoiceIds", invoiceId\)/);
    assert.match(list, /deleteInvoicesByIds/);
    assert.match(list, /if \(isBusy\) return;/);
    assert.match(list, /embeddedAppPathFromWindow/);
    assert.match(list, /navigate\(embeddedAppPathFromWindow\(resolveOrderPath\(orderGid\)\)\)/);
    assert.match(list, /Invoice deleted/);
    assert.doesNotMatch(list, /navigate\(`\/app\/invoice\/\$\{/);
  });

  it("makes bulk delete atomic and identifies the blocking invoice", () => {
    const lifecycle = readFileSync("app/invoice-lifecycle.server.ts", "utf8");
    const list = readFileSync("app/routes/app.sales-order._index.tsx", "utf8");
    assert.match(lifecycle, /Bulk deletion cancelled because/);
    assert.match(lifecycle, /prisma\.\$transaction/);
    assert.match(lifecycle, /Invoice already deleted/);
    assert.match(lifecycle, /merchantSafeInvoiceDeleteError/);
    assert.match(list, /Bulk deletion cancelled|identifying/);
    assert.match(list, /failedRows.length > 0 \|\| deletedRows.length === 0/);
  });

  it("loads an empty invoice list without returning 404", () => {
    const listLoader = readFileSync("app/routes/app.invoice._index.tsx", "utf8");
    const list = readFileSync("app/routes/app.sales-order._index.tsx", "utf8");
    const en = readFileSync("app/admin-locales/en.json", "utf8");
    const salesOrders = readFileSync("app/sales-orders.server.ts", "utf8");
    assert.match(salesOrders, /if \(sourceGids.length === 0\) return emptyPage\(\)/);
    assert.match(listLoader, /page.orders.length === 0/);
    assert.match(listLoader, /throw redirect/);
    assert.doesNotMatch(listLoader, /status: 404/);
    assert.match(en, /"list.emptyNoInvoicesYet": "No invoices found"/);
    assert.match(en, /"list.emptyNoInvoicesYetDesc": "Invoices will appear here when created."/);
    assert.match(list, /t\("list.emptyNoInvoicesYet"\)/);
    assert.match(list, /t\("list.goToSalesOrders"\)/);
  });

  it("handles void failures without crashing the invoice page", () => {
    const list = readFileSync("app/routes/app.sales-order._index.tsx", "utf8");
    const detail = readFileSync("app/routes/app.sales-order.$orderId.tsx", "utf8");
    const status = readFileSync("app/order-invoice-status.server.ts", "utf8");
    assert.match(list, /Invoice could not be voided/);
    assert.match(detail, /Invoice could not be voided/);
    assert.match(status, /if \(invoiceIds.length === 0\) return 0/);
    assert.doesNotMatch(status, /refundCreate|orderCancel/);
  });

  it("returns merchants to the invoice list after a detail delete", () => {
    const detail = readFileSync("app/routes/app.sales-order.$orderId.tsx", "utf8");
    assert.match(detail, /navigate\(embeddedAppPathFromWindow\(listPath\)\)/);
    assert.match(detail, /merchantSafeInvoiceDeleteError/);
  });
});

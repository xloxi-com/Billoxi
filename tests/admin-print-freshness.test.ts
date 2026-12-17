import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  createExtensionPrintAccessToken,
  currentSalesOrderPrintBlockReason,
  verifyExtensionPrintAccessToken,
} from "../app/extension-print-access.server.ts";
import {
  mapCurrentSalesOrderLineItems,
  mapCurrentSalesOrderTotals,
} from "../app/sales-order-current-mapper.ts";
import { currentLine, currentOrderTotals, moneyBag } from "./helpers.ts";

describe("admin print freshness", () => {
  it("signs a current Sales Order print token and rejects tampering", () => {
    process.env.SHOPIFY_API_SECRET = "test-secret";
    const token = createExtensionPrintAccessToken({
      shop: "fixture.myshopify.com",
      orderId: "1030",
      documents: ["sales-order"],
      now: 1_000,
    });
    const verified = verifyExtensionPrintAccessToken(token, 1_000);
    assert.equal(verified?.shop, "fixture.myshopify.com");
    assert.equal(verified?.orderId, "1030");
    assert.equal(verified?.documents, "sales-order");
    assert.equal(verifyExtensionPrintAccessToken(`${token}x`, 1_000), null);
    assert.equal(
      verifyExtensionPrintAccessToken(token, 1_000 + 11 * 60 * 1000),
      null,
    );
  });

  it("allows a reconciled synthetic current Sales Order and blocks a failed one", () => {
    const mapped = mapCurrentSalesOrderLineItems(
      [
        currentLine({
          sku: "SRV0147B",
          quantity: 5,
          currentQuantity: 1,
          originalUnitPriceSet: moneyBag("12.00"),
          priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
        }),
      ],
      {
        currencyCode: "EUR",
        taxesIncluded: false,
        currentTotalDiscounts: "0.00",
      },
    );
    const totals = mapCurrentSalesOrderTotals(
      currentOrderTotals({
        currentSubtotalPriceSet: moneyBag("12.00"),
        currentTotalPriceSet: moneyBag("12.00"),
        totalOutstandingSet: moneyBag("12.00"),
      }),
      mapped,
    );

    assert.equal(totals.reconciliationFailed, false);
    assert.equal(
      currentSalesOrderPrintBlockReason({
        reconciliationFailed: totals.reconciliationFailed,
      }),
      null,
    );
    assert.equal(
      currentSalesOrderPrintBlockReason({ reconciliationFailed: true }),
      "Sales Order totals do not reconcile with Shopify. Wait for automatic sync to finish, then retry.",
    );
    assert.equal(currentSalesOrderPrintBlockReason(null), "Order not found.");
  });

  it("rebuilds current Sales Order print HTML from a live token instead of a cached ticket", () => {
    const printRoute = readFileSync(
      "app/routes/extension-document-print.tsx",
      "utf8",
    );
    const printPages = readFileSync(
      "app/extension-print-pages.server.ts",
      "utf8",
    );
    const printAction = readFileSync(
      "extensions/download-sales-order-link/src/Action.jsx",
      "utf8",
    );

    assert.match(printRoute, /printToken/);
    assert.match(printRoute, /verifyExtensionPrintAccessToken/);
    assert.match(printRoute, /buildExtensionPrintPages/);
    assert.match(printRoute, /includesCurrentSalesOrder/);
    assert.match(printPages, /dataPolicy: "current-sales-order"/);
    assert.match(printPages, /bypassCache: true/);
    assert.match(printPages, /currentSalesOrderPrintBlockReason/);
    assert.match(printPages, /fetchSalesOrderDocument\(args.admin, orderGid, \{ shop: args.shop \}\)/);
    assert.match(printAction, /s-admin-print-action src=\{hasActivePlan \? src : null\}/);
    assert.match(printAction, /window\.setInterval\(refreshPreview, 30_000\)/);
  });
});

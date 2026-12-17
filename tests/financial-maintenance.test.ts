import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { assertValidShopifyWebhookHmac } from "../app/webhook-hmac.server.ts";
import {
  FINANCIAL_MAINTENANCE_MESSAGE,
  financialActionFailure,
  FinancialMaintenanceError,
} from "../app/financial-maintenance.server.ts";

describe("financial maintenance and webhook safety", () => {
  it("rejects invalid webhook HMAC before any inbox persist", async () => {
    process.env.SHOPIFY_API_SECRET = "test-secret";
    const request = new Request("https://billoxi.test/webhooks/orders/paid", {
      method: "POST",
      headers: { "X-Shopify-Hmac-Sha256": "invalid" },
      body: JSON.stringify({ id: 1 }),
    });
    await assert.rejects(
      () => assertValidShopifyWebhookHmac(request),
      (error: unknown) => error instanceof Response && error.status === 401,
    );
    const paid = readFileSync("app/routes/webhooks.orders.paid.tsx", "utf8");
    const hmacIndex = paid.indexOf("assertValidShopifyWebhookHmac");
    const holdIndex = paid.indexOf("holdFinancialWebhookIfPaused");
    assert.ok(hmacIndex >= 0 && holdIndex > hmacIndex);
  });

  it("accepts a valid webhook HMAC", async () => {
    process.env.SHOPIFY_API_SECRET = "test-secret";
    const body = JSON.stringify({ id: 1 });
    const hmac = createHmac("sha256", "test-secret")
      .update(body, "utf8")
      .digest("base64");
    const request = new Request("https://billoxi.test/webhooks/orders/paid", {
      method: "POST",
      headers: { "X-Shopify-Hmac-Sha256": hmac },
      body,
    });
    await assertValidShopifyWebhookHmac(request);
  });

  it("maps blocked financial writes to a maintenance failure, not success", () => {
    const failure = financialActionFailure(
      new FinancialMaintenanceError(),
      "Could not convert",
    );
    assert.equal(failure.ok, false);
    assert.equal(failure.status, 503);
    assert.equal(failure.error, FINANCIAL_MAINTENANCE_MESSAGE);
    const list = readFileSync("app/routes/app.sales-order._index.tsx", "utf8");
    const settings = readFileSync("app/routes/app.settings.tsx", "utf8");
    assert.match(list, /maintenanceActionResult/);
    assert.match(settings, /maintenanceActionResult/);
  });

  it("uses durable maintenance tables rather than in-memory flags", () => {
    const maintenance = readFileSync("app/financial-maintenance.server.ts", "utf8");
    const inbox = readFileSync("app/financial-webhook-inbox.server.ts", "utf8");
    const sql = readFileSync(
      "prisma/migrations/20261217190000_financial_write_maintenance/migration.sql",
      "utf8",
    );
    assert.match(maintenance, /FinancialMaintenanceState/);
    assert.match(maintenance, /FOR SHARE/);
    assert.match(maintenance, /waitForFinancialWriteDrain/);
    assert.doesNotMatch(maintenance, /modeAfterLease/);
    const paid = readFileSync("app/routes/webhooks.orders.paid.tsx", "utf8");
    assert.doesNotMatch(paid, /maybeReplayPendingFinancialWebhooks/);
    assert.match(inbox, /FinancialWebhookInbox/);
    assert.match(inbox, /ON CONFLICT \(shop, "webhookId"\)/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS "FinancialMaintenanceState"/);
    assert.doesNotMatch(sql, /archivedAt/);
    assert.doesNotMatch(sql, /DocumentNumberReservation/);
  });
});

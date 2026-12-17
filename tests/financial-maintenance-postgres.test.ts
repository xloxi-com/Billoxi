import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";

const isolated =
  process.env.BILLOXI_ISOLATED_PG === "1" &&
  /127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL || "");

describe("isolated postgres financial maintenance", { skip: !isolated }, () => {
  it("covers maintenance, webhook inbox, drain, identity and numbering", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      activateFinancialWritePause,
      completeFinancialMaintenance,
      countActiveFinancialWriteLeases,
      getFinancialMaintenanceMode,
      setFinancialMaintenanceMode,
      withFinancialWrite,
      FinancialMaintenanceError,
    } = await import("../app/financial-maintenance.server.ts");
    const {
      persistFinancialWebhookEvent,
      replayPendingFinancialWebhooks,
    } = await import("../app/financial-webhook-inbox.server.ts");
    const { assertValidShopifyWebhookHmac } = await import(
      "../app/webhook-hmac.server.ts"
    );
    const {
      markOrderInvoicedWithSnapshot,
      ensureInvoiceDocumentNumbers,
      getLastInvoiceAllocatedSequence,
    } = await import("../app/order-invoice-status.server.ts");
    const { markOrderDraft, ensureDraftDocumentNumbers } = await import(
      "../app/order-invoice-draft-status.server.ts"
    );
    const { markOrderPackingSlip, ensurePackingSlipDocumentNumbers } =
      await import("../app/order-packing-slip-status.server.ts");
    const { markOrderReturn, ensureReturnDocumentNumbers } = await import(
      "../app/order-return-status.server.ts"
    );
    const { saveNumberSeriesForShop, loadNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );
    const { resolveInvoiceLinkTarget, loadInvoiceById } = await import(
      "../app/invoice-lifecycle.server.ts"
    );
    const { PrismaClient } = await import("@prisma/client");

    const shop = "maint-a.myshopify.com";
    const otherShop = "maint-b.myshopify.com";
    const orderGid = "gid://shopify/Order/8801";
    const snapshot = {
      version: 1,
      shop,
      orderGid,
      total: "10.00",
      lineItems: [],
    };

    const cleanup = async () => {
      await setFinancialMaintenanceMode("normal");
      await prisma.$executeRaw`DELETE FROM "FinancialWebhookInbox" WHERE shop IN (${shop}, ${otherShop})`;
      await prisma.$executeRaw`DELETE FROM "FinancialWriteLease"`;
      await prisma.$executeRaw`DELETE FROM "OrderInvoiceStatus" WHERE shop IN (${shop}, ${otherShop})`;
      await prisma.$executeRaw`DELETE FROM "OrderInvoiceDraftStatus" WHERE shop IN (${shop}, ${otherShop})`;
      await prisma.$executeRaw`DELETE FROM "OrderPackingSlipStatus" WHERE shop IN (${shop}, ${otherShop})`;
      await prisma.$executeRaw`DELETE FROM "OrderReturnStatus" WHERE shop IN (${shop}, ${otherShop})`;
      await prisma.$executeRaw`DELETE FROM "OrderCreditNoteStatus" WHERE shop IN (${shop}, ${otherShop})`;
      await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop IN (${shop}, ${otherShop})`;
      await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop IN (${shop}, ${otherShop})`;
      await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop IN (${shop}, ${otherShop})`;
      await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop IN (${shop}, ${otherShop})`;
    };

    await cleanup();
    await setFinancialMaintenanceMode("normal");

    try {
    const other = new PrismaClient({
      datasources: { db: { url: process.env.DATABASE_URL } },
    });
    await setFinancialMaintenanceMode("financial_write_pause");
    const shared = await other.$queryRaw<Array<{ mode: string }>>`
      SELECT mode FROM "FinancialMaintenanceState" WHERE id = 'global'
    `;
    assert.equal(shared[0]?.mode, "financial_write_pause");
    assert.equal(await getFinancialMaintenanceMode(), "financial_write_pause");

    await assert.rejects(
      () => markOrderInvoicedWithSnapshot(shop, orderGid, snapshot),
      FinancialMaintenanceError,
    );
    await assert.rejects(
      () => markOrderDraft(shop, "gid://shopify/Order/8802"),
      FinancialMaintenanceError,
    );
    const series = await loadNumberSeriesForShop(shop);
    await assert.rejects(
      () => saveNumberSeriesForShop(shop, series),
      FinancialMaintenanceError,
    );

    process.env.SHOPIFY_API_SECRET = "isolated-secret";
    const invalid = new Request("https://billoxi.test/webhooks", {
      method: "POST",
      headers: { "X-Shopify-Hmac-Sha256": "nope" },
      body: "{}",
    });
    await assert.rejects(() => assertValidShopifyWebhookHmac(invalid));
    const invalidCount = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM "FinancialWebhookInbox" WHERE shop = ${shop}
    `;
    assert.equal(invalidCount[0]?.count, 0);

    const body = JSON.stringify({ id: 8801 });
    const hmac = createHmac("sha256", "isolated-secret")
      .update(body, "utf8")
      .digest("base64");
    const valid = new Request("https://billoxi.test/webhooks", {
      method: "POST",
      headers: {
        "X-Shopify-Hmac-Sha256": hmac,
        "X-Shopify-Webhook-Id": "wh-1",
        "X-Shopify-Event-Id": "evt-1",
      },
      body,
    });
    await assertValidShopifyWebhookHmac(valid);
    const stored = await persistFinancialWebhookEvent({
      shop,
      topic: "orders/cancelled",
      webhookId: "wh-1",
      eventId: "evt-1",
      orderGid,
    });
    assert.equal(stored.stored, true);
    assert.equal(stored.duplicate, false);
    const duplicate = await persistFinancialWebhookEvent({
      shop,
      topic: "orders/cancelled",
      webhookId: "wh-1",
      eventId: "evt-1",
      orderGid,
    });
    assert.equal(duplicate.duplicate, true);
    const otherTenant = await persistFinancialWebhookEvent({
      shop: otherShop,
      topic: "orders/cancelled",
      webhookId: "wh-1",
      orderGid,
    });
    assert.equal(otherTenant.duplicate, false);

    await setFinancialMaintenanceMode("normal");
    const firstInvoice = await markOrderInvoicedWithSnapshot(
      shop,
      orderGid,
      snapshot,
    );
    const lastBefore = await getLastInvoiceAllocatedSequence(shop);
    await persistFinancialWebhookEvent({
      shop,
      topic: "orders/paid",
      webhookId: "wh-paid-1",
      orderGid,
    });
    await prisma.$executeRaw`
      UPDATE "ShopSettings"
      SET "invoiceSettings" = '{"autoOnPaid":true}'::jsonb
      WHERE shop = ${shop}
    `;
    const replay = await replayPendingFinancialWebhooks({ limit: 10 });
    assert.ok(replay.processed >= 1);
    const invoices = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM "OrderInvoiceStatus" WHERE shop = ${shop}
    `;
    assert.equal(invoices[0]?.count, 1);
    assert.equal(await getLastInvoiceAllocatedSequence(shop), lastBefore);
    const numbered = await prisma.$queryRaw<Array<{ documentNumber: string }>>`
      SELECT "documentNumber" FROM "OrderInvoiceStatus"
      WHERE shop = ${shop} AND "orderGid" = ${orderGid}
    `;
    assert.equal(numbered[0]?.documentNumber, firstInvoice);

    await persistFinancialWebhookEvent({
      shop,
      topic: "returns/approve",
      webhookId: "wh-fail-1",
      orderGid,
    });
    const failedReplay = await replayPendingFinancialWebhooks({ limit: 5 });
    assert.ok(failedReplay.failed >= 1);
    const failedRow = await prisma.$queryRaw<
      Array<{ status: string; attempts: number }>
    >`
      SELECT status, attempts FROM "FinancialWebhookInbox"
      WHERE shop = ${shop} AND "webhookId" = 'wh-fail-1'
    `;
    assert.ok(["pending", "failed"].includes(failedRow[0]?.status || ""));
    assert.ok((failedRow[0]?.attempts || 0) >= 1);

    await prisma.$executeRaw`
      INSERT INTO "FinancialWebhookInbox" (
        id, shop, topic, "webhookId", "orderGid", status, attempts, "createdAt", "updatedAt"
      ) VALUES (
        'stale-processing-1',
        ${shop},
        'orders/cancelled',
        'wh-stale-1',
        ${orderGid},
        'processing',
        1,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP - INTERVAL '10 minutes'
      )
    `;
    const recovered = await replayPendingFinancialWebhooks({ limit: 10 });
    assert.ok(recovered.processed >= 1);
    const stale = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM "FinancialWebhookInbox"
      WHERE id = 'stale-processing-1'
    `;
    assert.equal(stale[0]?.status, "completed");

    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;
    const inFlight = withFinancialWrite(shop, "drain-test", async () => {
      entered = true;
      await hold;
    });
    const started = Date.now();
    while (!entered && Date.now() - started < 5000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(entered, true);
    assert.ok((await countActiveFinancialWriteLeases()) >= 1);
    const pausePromise = activateFinancialWritePause({ timeoutMs: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.ok((await countActiveFinancialWriteLeases()) >= 1);
    await assert.rejects(
      () => markOrderDraft(shop, "gid://shopify/Order/8803"),
      FinancialMaintenanceError,
    );
    release();
    await inFlight;
    const paused = await pausePromise;
    assert.equal(paused.drained, true);
    assert.equal(await countActiveFinancialWriteLeases(), 0);

    await completeFinancialMaintenance();
    assert.equal(await getFinancialMaintenanceMode(), "normal");

    const original = await loadInvoiceById(
      shop,
      (
        await prisma.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "OrderInvoiceStatus"
          WHERE shop = ${shop} AND "orderGid" = ${orderGid}
          LIMIT 1
        `
      )[0]!.id,
    );
    assert.ok(original);
    await prisma.$executeRaw`
      UPDATE "OrderInvoiceStatus"
      SET "voidedAt" = CURRENT_TIMESTAMP, "lifecycleStatus" = 'voided'
      WHERE id = ${original!.id}
    `;
    await prisma.$executeRaw`
      INSERT INTO "OrderInvoiceStatus" (
        id, shop, "orderGid", "invoicedAt", "documentNumber", sequence,
        "createdAt", "updatedAt", "lifecycleStatus", "replacesInvoiceId"
      ) VALUES (
        'replacement-invoice-1',
        ${shop},
        ${orderGid},
        CURRENT_TIMESTAMP,
        'INV-REPL-1',
        2,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP,
        'issued',
        ${original!.id}
      )
    `;
    const exact = await resolveInvoiceLinkTarget(shop, orderGid, original!.id);
    assert.equal(exact.status, "found");
    if (exact.status === "found") {
      assert.equal(exact.invoice.id, original!.id);
      assert.equal(exact.invoice.documentNumber, firstInvoice);
    }
    const ambiguous = await resolveInvoiceLinkTarget(shop, orderGid);
    assert.equal(ambiguous.status, "ambiguous");
    const wrongShop = await loadInvoiceById(otherShop, original!.id);
    assert.equal(wrongShop, null);

    await prisma.$executeRaw`
      UPDATE "OrderInvoiceStatus"
      SET "archivedAt" = CURRENT_TIMESTAMP
      WHERE id = ${original!.id}
    `;
    const archived = await loadInvoiceById(shop, original!.id);
    assert.ok(archived?.archivedAt);

    const originalAfterEnsure = await loadInvoiceById(shop, original!.id);
    assert.equal(originalAfterEnsure?.documentNumber, firstInvoice);
    await ensureInvoiceDocumentNumbers(shop, [orderGid]);
    const originalStill = await loadInvoiceById(shop, original!.id);
    assert.equal(originalStill?.documentNumber, firstInvoice);
    const afterEnsure = await getLastInvoiceAllocatedSequence(shop);
    assert.ok((afterEnsure ?? 0) >= (lastBefore ?? 0));

    const draftOnce = await markOrderDraft(shop, "gid://shopify/Order/8810");
    const draftTwice = await markOrderDraft(shop, "gid://shopify/Order/8810");
    assert.equal(draftOnce, draftTwice);
    const draftEnsure = await ensureDraftDocumentNumbers(shop, [
      "gid://shopify/Order/8810",
    ]);
    assert.equal(draftEnsure.get("gid://shopify/Order/8810"), draftOnce);

    const packing = await markOrderPackingSlip(shop, "gid://shopify/Order/8811");
    const packingEnsure = await ensurePackingSlipDocumentNumbers(shop, [
      "gid://shopify/Order/8811",
    ]);
    assert.equal(packingEnsure.get("gid://shopify/Order/8811"), packing);
    await prisma.$executeRaw`
      INSERT INTO "ShopSettings" (id, shop, "storeDetails", "returnOrderNumbersSyncedAt", "createdAt", "updatedAt")
      VALUES ('settings-ret-1', ${shop}, '{}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT (shop) DO UPDATE SET "returnOrderNumbersSyncedAt" = CURRENT_TIMESTAMP
    `;
    const returned = await markOrderReturn(shop, "gid://shopify/Order/8812");
    if (returned) {
      const returnEnsure = await ensureReturnDocumentNumbers(shop, [
        "gid://shopify/Order/8812",
      ]);
      assert.equal(returnEnsure.get("gid://shopify/Order/8812"), returned);
    }

    const reservationCount = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop} AND "documentNumber" = ${firstInvoice}
    `;
    assert.equal(reservationCount[0]?.count, 1);

    const unique = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'OrderInvoiceStatus'
        AND indexname = 'OrderInvoiceStatus_shop_orderGid_key'
    `;
    assert.equal(unique.length, 0);

    await other.$disconnect();
    await cleanup();
    await prisma.$disconnect();
    } finally {
      await setFinancialMaintenanceMode("normal");
    }
  });
});

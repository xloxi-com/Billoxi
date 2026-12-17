import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  bumpSalesOrderListRevision,
  currentSalesOrderListRevisionMemory,
  readSalesOrderListRevision,
  resetSalesOrderListRevisionMemoryForTests,
  SALES_ORDER_LIST_REVISION_ACTION,
} from "../app/shop-sales-order-list-revision.server.ts";
import { invalidateSalesOrdersCacheShared } from "../app/sales-orders.server.ts";
import { invalidateCurrentOrderViews } from "../app/webhook-order-invalidation.server.ts";
import {
  currentOrderGeneration,
  resetOrderSyncStateForTests,
} from "../app/order-sync-state.server.ts";
import prisma from "../app/db.server.ts";

const isolated =
  process.env.BILLOXI_ISOLATED_PG === "1" &&
  /127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL || "");

describe("Sales Order list cross-instance revision", () => {
  it("keeps revision memory isolated per shop", async () => {
    resetSalesOrderListRevisionMemoryForTests();
    const a = await bumpSalesOrderListRevision("a-list-rev.myshopify.com");
    const bMem = currentSalesOrderListRevisionMemory("b-list-rev.myshopify.com");
    assert.equal(bMem, 0);
    assert.ok(a > 0);
  });

  it("webhook invalidation bumps generation and shared list revision", async () => {
    resetOrderSyncStateForTests();
    resetSalesOrderListRevisionMemoryForTests();
    const shop = `webhook-list-rev-${Date.now()}.myshopify.com`;
    const before = await readSalesOrderListRevision(shop);
    const started = Date.now();
    const revision = await invalidateCurrentOrderViews(
      shop,
      "gid://shopify/Order/991",
    );
    const elapsedMs = Date.now() - started;
    assert.ok(revision >= before);
    assert.equal(currentOrderGeneration(shop, "gid://shopify/Order/991"), 1);
    assert.ok(
      elapsedMs < 5_000,
      `shared invalidation took too long: ${elapsedMs}ms`,
    );
    console.log(
      `[latency] invalidateCurrentOrderViews shared bump: ${elapsedMs}ms`,
    );
  });
});

describe(
  "isolated postgres Sales Order list revision",
  { skip: !isolated },
  () => {
    it("survives isolate memory clear (simulates second Vercel instance)", async () => {
      const shop = `so-list-rev-${Date.now()}.myshopify.com`;
      try {
        const bumped = await bumpSalesOrderListRevision(shop);
        assert.ok(bumped > 0);

        // Simulate another Vercel isolate with empty memory.
        resetSalesOrderListRevisionMemoryForTests();
        assert.equal(currentSalesOrderListRevisionMemory(shop), 0);

        const started = Date.now();
        const fromDb = await readSalesOrderListRevision(shop);
        const readMs = Date.now() - started;
        assert.equal(fromDb, bumped);
        assert.ok(readMs < 3_000, `cross-isolate read took ${readMs}ms`);
        console.log(
          `[latency] cross-isolate revision read after webhook: ${readMs}ms`,
        );

        const second = await invalidateSalesOrdersCacheShared(shop);
        assert.ok(second >= bumped);

        resetSalesOrderListRevisionMemoryForTests();
        const afterSecond = await readSalesOrderListRevision(shop);
        assert.equal(afterSecond, second);

        const rows = await prisma.$queryRaw<Array<{ action: string; shop: string }>>`
          SELECT action, shop FROM "DocumentEventLog"
          WHERE shop = ${shop} AND action = ${SALES_ORDER_LIST_REVISION_ACTION}
        `;
        assert.equal(rows.length, 1);
        assert.equal(rows[0]?.shop, shop);
      } finally {
        await prisma.$executeRaw`
          DELETE FROM "DocumentEventLog"
          WHERE shop = ${shop} AND action = ${SALES_ORDER_LIST_REVISION_ACTION}
        `;
        resetSalesOrderListRevisionMemoryForTests();
      }
    });

    it("does not leak revision across shops", async () => {
      const shopA = `so-list-rev-a-${Date.now()}.myshopify.com`;
      const shopB = `so-list-rev-b-${Date.now()}.myshopify.com`;
      try {
        const revA = await bumpSalesOrderListRevision(shopA);
        resetSalesOrderListRevisionMemoryForTests();
        const revB = await readSalesOrderListRevision(shopB);
        assert.equal(revB, 0);
        const readA = await readSalesOrderListRevision(shopA);
        assert.equal(readA, revA);
      } finally {
        await prisma.$executeRaw`
          DELETE FROM "DocumentEventLog"
          WHERE shop IN (${shopA}, ${shopB})
            AND action = ${SALES_ORDER_LIST_REVISION_ACTION}
        `;
        resetSalesOrderListRevisionMemoryForTests();
      }
    });

    it("keeps the max revision under concurrent bumps", async () => {
      const shop = `so-list-rev-race-${Date.now()}.myshopify.com`;
      try {
        const results = await Promise.all(
          Array.from({ length: 20 }, () => bumpSalesOrderListRevision(shop)),
        );
        resetSalesOrderListRevisionMemoryForTests();
        const stored = await readSalesOrderListRevision(shop);
        assert.equal(stored, Math.max(...results));
        const rows = await prisma.$queryRaw<Array<{ count: number | bigint }>>`
          SELECT count FROM "DocumentEventLog"
          WHERE shop = ${shop} AND action = ${SALES_ORDER_LIST_REVISION_ACTION}
        `;
        assert.equal(rows.length, 1);
        assert.ok(Number(rows[0]?.count) >= 20);
      } finally {
        await prisma.$executeRaw`
          DELETE FROM "DocumentEventLog"
          WHERE shop = ${shop} AND action = ${SALES_ORDER_LIST_REVISION_ACTION}
        `;
        resetSalesOrderListRevisionMemoryForTests();
      }
    });

    it("excludes revision rows from merchant activity event queries", async () => {
      const shop = `so-list-rev-ui-${Date.now()}.myshopify.com`;
      try {
        await bumpSalesOrderListRevision(shop);
        const { loadRecentDocumentEvents } = await import(
          "../app/document-event-log.server.ts"
        );
        const events = await loadRecentDocumentEvents(shop, 50);
        assert.equal(
          events.some((event) => event.action === SALES_ORDER_LIST_REVISION_ACTION),
          false,
        );
        assert.equal(
          events.every((event) =>
            ["printed", "downloaded", "sent", "uploaded"].includes(event.action),
          ),
          true,
        );
      } finally {
        await prisma.$executeRaw`
          DELETE FROM "DocumentEventLog"
          WHERE shop = ${shop} AND action = ${SALES_ORDER_LIST_REVISION_ACTION}
        `;
        resetSalesOrderListRevisionMemoryForTests();
      }
    });
  },
);

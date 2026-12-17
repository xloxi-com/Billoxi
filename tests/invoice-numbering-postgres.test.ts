import assert from "node:assert/strict";
import { describe, it } from "node:test";

const isolated =
  process.env.BILLOXI_ISOLATED_PG === "1" &&
  /127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL || "");

describe("isolated postgres invoice numbering", { skip: !isolated }, () => {
  it("protects deleted, voided, concurrent and tenant numbering", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoiced,
      voidOrdersInvoice,
      getLastInvoiceAllocatedSequence,
    } = await import("../app/order-invoice-status.server.ts");
    const { unmarkOrdersDraft } = await import(
      "../app/order-invoice-draft-status.server.ts"
    );
    const { persistInvoiceNumberHighWater } = await import(
      "../app/invoice-number-high-water.server.ts"
    );

    const shopA = "numbering-a.myshopify.com";
    const shopB = "numbering-b.myshopify.com";
    const order1 = "gid://shopify/Order/7001";
    const order2 = "gid://shopify/Order/7002";
    const order3 = "gid://shopify/Order/7003";
    const orderDraft = "gid://shopify/Order/7004";

    const shopFail = "numbering-fail.myshopify.com";
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceStatus" WHERE shop IN (${shopA}, ${shopB}, ${shopFail})`;
    await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop IN (${shopA}, ${shopB}, ${shopFail})`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop IN (${shopA}, ${shopB}, ${shopFail})`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop IN (${shopA}, ${shopB}, ${shopFail})`;
    await prisma.$executeRaw`DELETE FROM "DocumentEventLog" WHERE shop IN (${shopA}, ${shopB}, ${shopFail})`;
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceDraftStatus" WHERE shop IN (${shopA}, ${shopB}, ${shopFail})`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop IN (${shopA}, ${shopB}, ${shopFail})`;

    const snapshot = (shop: string, orderGid: string) => ({
      version: 1,
      shop,
      orderGid,
      total: "680.50",
      lineItems: [],
    });

    const first = await markOrderInvoicedWithSnapshot(
      shopA,
      order1,
      snapshot(shopA, order1),
    );
    assert.equal(first, "INV-0001");

    const archived = await unmarkOrdersInvoiced(shopA, [order1]);
    assert.equal(archived, 1);
    const stillThere = await prisma.$queryRaw<
      Array<{ documentNumber: string; archivedAt: Date | null }>
    >`
      SELECT "documentNumber", "archivedAt" FROM "OrderInvoiceStatus"
      WHERE shop = ${shopA} AND "orderGid" = ${order1}
    `;
    assert.equal(stillThere[0]?.documentNumber, first);
    assert.equal(Boolean(stillThere[0]?.archivedAt), true);

    await prisma.$executeRaw`
      INSERT INTO "DocumentEventLog" (
        id, shop, action, "documentKind", "documentNumber", "createdAt"
      ) VALUES (
        'evt-a-1', ${shopA}, 'downloaded', 'invoice', ${first}, CURRENT_TIMESTAMP
      )
    `;
    await prisma.$executeRaw`
      DELETE FROM "OrderInvoiceStatus" WHERE shop = ${shopA} AND "orderGid" = ${order1}
    `;
    const recoveredLast = await getLastInvoiceAllocatedSequence(shopA);
    assert.equal(recoveredLast, 1);
    const second = await markOrderInvoicedWithSnapshot(
      shopA,
      order2,
      snapshot(shopA, order2),
    );
    assert.equal(second, "INV-0002");

    await voidOrdersInvoice(shopA, [order2]);
    const afterVoid = await getLastInvoiceAllocatedSequence(shopA);
    assert.equal(afterVoid, 2);

    await persistInvoiceNumberHighWater(shopA, 2);
    await prisma.$executeRaw`
      UPDATE "ShopSettings"
      SET "numberSeries" = jsonb_set(
        COALESCE("numberSeries", '{}'::jsonb),
        '{invoice,nextSequence}',
        '1'::jsonb,
        true
      )
      WHERE shop = ${shopA}
    `;
    const concurrent = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        markOrderInvoicedWithSnapshot(
          shopA,
          `gid://shopify/Order/71${index}`,
          snapshot(shopA, `gid://shopify/Order/71${index}`),
        ),
      ),
    );
    assert.equal(new Set(concurrent).size, 6);
    assert.equal(concurrent.includes("INV-0001"), false);
    assert.equal(concurrent.includes("INV-0002"), false);

    const otherShop = await markOrderInvoicedWithSnapshot(
      shopB,
      order3,
      snapshot(shopB, order3),
    );
    assert.equal(otherShop, "INV-0001");

    await prisma.$executeRaw`
      INSERT INTO "OrderInvoiceDraftStatus" (
        id, shop, "orderGid", "draftedAt", "createdAt", "updatedAt"
      ) VALUES (
        'draft-a-1', ${shopA}, ${orderDraft}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      )
    `;
    const highWaterBeforeDraftDelete = await getLastInvoiceAllocatedSequence(shopA);
    await unmarkOrdersDraft(shopA, [orderDraft]);
    const highWaterAfterDraftDelete = await getLastInvoiceAllocatedSequence(shopA);
    assert.equal(highWaterAfterDraftDelete, highWaterBeforeDraftDelete);

    await prisma.$executeRaw`
      ALTER TABLE "OrderInvoiceStatus"
      ADD CONSTRAINT numbering_verify_reject_snapshot
      CHECK (shop <> 'numbering-fail.myshopify.com' OR "financialSnapshot" IS NULL)
    `;
    await assert.rejects(() =>
      markOrderInvoicedWithSnapshot(
        "numbering-fail.myshopify.com",
        "gid://shopify/Order/7999",
        snapshot("numbering-fail.myshopify.com", "gid://shopify/Order/7999"),
      ),
    );
    const failedRows = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count
      FROM "OrderInvoiceStatus"
      WHERE shop = 'numbering-fail.myshopify.com'
    `;
    assert.equal(failedRows[0]?.count, 0);
    const failedReservations = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count
      FROM "DocumentNumberReservation"
      WHERE shop = 'numbering-fail.myshopify.com'
    `;
    assert.equal(failedReservations[0]?.count, 0);
    await prisma.$executeRaw`
      ALTER TABLE "OrderInvoiceStatus" DROP CONSTRAINT numbering_verify_reject_snapshot
    `;

    await voidOrdersInvoice(shopA, [order2]);
    const replacement = await markOrderInvoicedWithSnapshot(
      shopA,
      order2,
      snapshot(shopA, order2),
      { allowReplacement: true, correctionReason: "Original invoice voided" },
    );
    assert.notEqual(replacement, second);
    const history = await prisma.$queryRaw<
      Array<{ documentNumber: string; replacesInvoiceId: string | null }>
    >`
      SELECT "documentNumber", "replacesInvoiceId"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shopA} AND "orderGid" = ${order2}
      ORDER BY "invoicedAt" ASC
    `;
    assert.equal(history.length, 2);
    assert.equal(history[0]?.documentNumber, second);
    assert.equal(history[1]?.documentNumber, replacement);
    assert.equal(Boolean(history[1]?.replacesInvoiceId), true);

    const concurrentHundred = await Promise.all(
      Array.from({ length: 100 }, (_, index) => {
        const orderGid = `gid://shopify/Order/8${String(index).padStart(3, "0")}`;
        return markOrderInvoicedWithSnapshot(
          shopA,
          orderGid,
          snapshot(shopA, orderGid),
        );
      }),
    );
    assert.equal(new Set(concurrentHundred).size, 100);

    const sameOrder = await Promise.all(
      Array.from({ length: 8 }, () =>
        markOrderInvoicedWithSnapshot(
          shopA,
          "gid://shopify/Order/9001",
          snapshot(shopA, "gid://shopify/Order/9001"),
        ),
      ),
    );
    assert.equal(new Set(sameOrder).size, 1);

    await prisma.$disconnect();
  });
});

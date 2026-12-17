import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

const isolated =
  process.env.BILLOXI_ISOLATED_PG === "1" &&
  /127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL || "");

function snapshot(
  shop: string,
  orderGid: string,
  extras: Record<string, unknown> = {},
) {
  return {
    version: 1,
    shop,
    orderGid,
    total: "12.10",
    currencyCode: "EUR",
    lineItems: [],
    issuePaidAmount: "0.00",
    issueRefundedAmount: "0.00",
    issueFinancialStatus: "PENDING",
    shopifyTestOrder: false,
    ...extras,
  };
}

function testSnapshot(shop: string, orderGid: string, extras: Record<string, unknown> = {}) {
  return snapshot(shop, orderGid, { shopifyTestOrder: true, ...extras });
}

async function cleanup(
  prisma: {
    $executeRaw: (
      query: TemplateStringsArray,
      ...values: unknown[]
    ) => Promise<unknown>;
  },
  shops: string[],
) {
  for (const shop of shops) {
    await prisma.$executeRaw`DELETE FROM "OrderCreditNoteStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceDraftStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${shop}`;
  }
}

describe("isolated postgres invoice tail reuse eligibility", { skip: !isolated }, () => {
  it("reuses only verified test or unissued tails and permanently protects genuine numbers", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoiced,
      unmarkOrdersInvoicedDetailed,
      voidOrdersInvoice,
    } = await import("../app/order-invoice-status.server.ts");
    const {
      deleteInvoicesByIds,
      loadInvoiceById,
      markInvoiceCredited,
      resolveInvoiceLinkTarget,
    } = await import("../app/invoice-lifecycle.server.ts");
    const { markOrderCreditNote } = await import(
      "../app/order-credit-note-status.server.ts"
    );
    const { peekNextDocumentNumber } = await import(
      "../app/transaction-number.server.ts"
    );
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );

    const shop = "reuse-a.myshopify.com";
    await cleanup(prisma, [shop]);
    const series = await loadNumberSeriesForShop(shop);
    await saveNumberSeriesForShop(shop, {
      ...series,
      invoice: {
        ...series.invoice,
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
      },
    });

    const peek = () =>
      peekNextDocumentNumber(shop, "invoice", {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
      });
    const issueGenuine = (orderGid: string, extras: Record<string, unknown> = {}) =>
      markOrderInvoicedWithSnapshot(shop, orderGid, snapshot(shop, orderGid, extras));
    const issueTest = (orderGid: string, extras: Record<string, unknown> = {}) =>
      markOrderInvoicedWithSnapshot(shop, orderGid, testSnapshot(shop, orderGid, extras));
    const invoiceId = async (orderGid: string) =>
      (
        await prisma.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "OrderInvoiceStatus"
          WHERE shop = ${shop} AND "orderGid" = ${orderGid}
          ORDER BY "invoicedAt" DESC
          LIMIT 1
        `
      )[0]!.id;
    const reservationStatus = async (documentNumber: string) =>
      (
        await prisma.$queryRaw<Array<{ lifecycleStatus: string }>>`
          SELECT "lifecycleStatus" FROM "DocumentNumberReservation"
          WHERE shop = ${shop} AND "documentNumber" = ${documentNumber}
          ORDER BY "allocatedAt" DESC
          LIMIT 1
        `
      )[0]?.lifecycleStatus;

    const genuineOrders = [1, 2, 3, 4, 5, 6].map(
      (n) => `gid://shopify/Order/81${n}`,
    );
    const genuineIssued: string[] = [];
    for (const orderGid of genuineOrders) genuineIssued.push(await issueGenuine(orderGid));
    assert.deepEqual(genuineIssued, [
      "INV-000001",
      "INV-000002",
      "INV-000003",
      "INV-000004",
      "INV-000005",
      "INV-000006",
    ]);

    const issuedBlocked = await deleteInvoicesByIds(shop, [
      await invoiceId(genuineOrders[5]!),
    ]);
    assert.equal(issuedBlocked[0]?.ok, false);
    assert.equal((await peek()).documentNumber, "INV-000007");

    const spoofIssued = await deleteInvoicesByIds(
      shop,
      [await invoiceId(genuineOrders[5]!)],
      { confirmTestInvoice: true },
    );
    assert.equal(spoofIssued[0]?.ok, false);
    assert.equal(
      (
        await prisma.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "OrderInvoiceStatus"
          WHERE shop = ${shop} AND "documentNumber" = 'INV-000006'
        `
      ).length,
      1,
    );

    await voidOrdersInvoice(shop, [genuineOrders[5]!]);
    await unmarkOrdersInvoiced(shop, [genuineOrders[5]!]);
    assert.equal(await reservationStatus("INV-000006"), "deleted");
    assert.equal((await peek()).documentNumber, "INV-000007");
    const highWaterAfterGenuine = await prisma.$queryRaw<
      Array<{ lastAllocatedSequence: number }>
    >`
      SELECT "lastAllocatedSequence" FROM "DocumentNumberHighWater"
      WHERE shop = ${shop} AND "documentType" = 'invoice'
    `;
    assert.equal(highWaterAfterGenuine[0]?.lastAllocatedSequence, 6);

    await voidOrdersInvoice(shop, [genuineOrders[2]!]);
    await unmarkOrdersInvoiced(shop, [genuineOrders[2]!]);
    assert.equal(await reservationStatus("INV-000003"), "deleted");
    assert.equal((await peek()).documentNumber, "INV-000007");

    const refundedOrder = "gid://shopify/Order/8201";
    await issueGenuine(refundedOrder, {
      issueRefundedAmount: "12.10",
      issueFinancialStatus: "REFUNDED",
    });
    await voidOrdersInvoice(shop, [refundedOrder]);
    await unmarkOrdersInvoiced(shop, [refundedOrder]);
    assert.equal(await reservationStatus("INV-000007"), "deleted");
    assert.equal((await peek()).documentNumber, "INV-000008");

    const creditedOrder = "gid://shopify/Order/8202";
    await issueGenuine(creditedOrder);
    const creditedId = await invoiceId(creditedOrder);
    await markOrderCreditNote(shop, creditedOrder, {
      invoiceId: creditedId,
      amount: "12.10",
      reason: "Full credit",
    });
    await markInvoiceCredited(shop, creditedId);
    const creditedDelete = await unmarkOrdersInvoicedDetailed(shop, [creditedOrder]);
    assert.equal(creditedDelete[0]?.ok, false);
    assert.equal(await loadInvoiceById(shop, creditedId) != null, true);
    assert.equal(await reservationStatus("INV-000008"), "issued");
    assert.equal((await peek()).documentNumber, "INV-000009");

    const unknownOrder = "gid://shopify/Order/8203";
    await markOrderInvoicedWithSnapshot(shop, unknownOrder, {
      version: 1,
      shop,
      orderGid: unknownOrder,
      total: "12.10",
      currencyCode: "EUR",
      lineItems: [],
    });
    const unknownDelete = await deleteInvoicesByIds(
      shop,
      [await invoiceId(unknownOrder)],
      { confirmTestInvoice: true },
    );
    assert.equal(unknownDelete[0]?.ok, false);
    await voidOrdersInvoice(shop, [unknownOrder]);
    await unmarkOrdersInvoiced(shop, [unknownOrder]);
    assert.equal(await reservationStatus("INV-000009"), "deleted");
    assert.equal((await peek()).documentNumber, "INV-000010");

    const testOrders = [1, 2, 3, 4, 5].map((n) => `gid://shopify/Order/83${n}`);
    const testIssued: string[] = [];
    for (const orderGid of testOrders) testIssued.push(await issueTest(orderGid));
    assert.deepEqual(testIssued, [
      "INV-000010",
      "INV-000011",
      "INV-000012",
      "INV-000013",
      "INV-000014",
    ]);
    const lastTestId = await invoiceId(testOrders[4]!);
    const unpaidReuse = await deleteInvoicesByIds(shop, [lastTestId], {
      confirmTestInvoice: true,
    });
    assert.equal(unpaidReuse[0]?.ok, true);
    assert.equal(await reservationStatus("INV-000014"), "released");
    assert.equal((await peek()).documentNumber, "INV-000014");
    const reusedTest = await issueTest("gid://shopify/Order/836");
    assert.equal(reusedTest, "INV-000014");
    const sixthTest = await issueTest("gid://shopify/Order/837");
    assert.equal(sixthTest, "INV-000015");
    const sixthTestId = await invoiceId("gid://shopify/Order/837");
    const sixthDeleted = await deleteInvoicesByIds(shop, [sixthTestId], {
      confirmTestInvoice: true,
    });
    assert.equal(sixthDeleted[0]?.ok, true);
    assert.equal((await peek()).documentNumber, "INV-000015");

    const paidTestOrder = "gid://shopify/Order/838";
    await issueTest(paidTestOrder, {
      issuePaidAmount: "12.10",
      issueFinancialStatus: "PAID",
    });
    const paidTestId = await invoiceId(paidTestOrder);
    const paidDeleted = await deleteInvoicesByIds(shop, [paidTestId], {
      confirmTestInvoice: true,
    });
    assert.equal(paidDeleted[0]?.ok, true);
    assert.equal(await reservationStatus("INV-000015"), "deleted");
    assert.equal((await peek()).documentNumber, "INV-000016");

    const bulkTestOrders = ["gid://shopify/Order/839", "gid://shopify/Order/840"];
    await issueTest(bulkTestOrders[0]!);
    await issueTest(bulkTestOrders[1]!);
    const bulkIds = [
      await invoiceId(bulkTestOrders[0]!),
      await invoiceId(bulkTestOrders[1]!),
    ];
    const bulkDeleted = await deleteInvoicesByIds(shop, bulkIds, {
      confirmTestInvoice: true,
      bulk: true,
    });
    assert.equal(bulkDeleted.filter((row) => row.ok).length, 2);
    assert.equal((await peek()).documentNumber, "INV-000018");

    const unissuedId = randomUUID();
    const unissuedOrder = "gid://shopify/Order/841";
    await prisma.$executeRaw`
      INSERT INTO "OrderInvoiceStatus" (
        id, shop, "orderGid", "invoicedAt", sequence, "documentNumber",
        "lifecycleStatus", "createdAt", "updatedAt"
      )
      VALUES (
        ${unissuedId},
        ${shop},
        ${unissuedOrder},
        CURRENT_TIMESTAMP,
        18,
        'INV-000018',
        'unissued',
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
    `;
    await prisma.$executeRaw`
      INSERT INTO "DocumentNumberReservation" (
        id, shop, "documentType", "seriesKey", sequence, "documentNumber",
        "documentId", "orderGid", "lifecycleStatus", "allocatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${shop},
        'invoice',
        ${"INV-\u001f"},
        18,
        'INV-000018',
        ${unissuedId},
        ${unissuedOrder},
        'reserved',
        CURRENT_TIMESTAMP
      )
    `;
    await prisma.$executeRaw`
      INSERT INTO "DocumentNumberHighWater" (
        id, shop, "documentType", "seriesKey", "lastAllocatedSequence",
        "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${shop},
        'invoice',
        ${"INV-\u001f"},
        18,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (shop, "documentType", "seriesKey")
      DO UPDATE SET
        "lastAllocatedSequence" = 18,
        "updatedAt" = CURRENT_TIMESTAMP
    `;
    await prisma.$executeRaw`
      INSERT INTO "InvoiceNumberHighWater" (
        id, shop, "lastAllocatedSequence", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${shop},
        18,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (shop)
      DO UPDATE SET
        "lastAllocatedSequence" = 18,
        "updatedAt" = CURRENT_TIMESTAMP
    `;
    const unissuedDeleted = await deleteInvoicesByIds(shop, [unissuedId]);
    assert.equal(unissuedDeleted[0]?.ok, true);
    assert.equal(await reservationStatus("INV-000018"), "released");
    assert.equal((await peek()).documentNumber, "INV-000018");

    const claimed = await Promise.all([
      issueGenuine("gid://shopify/Order/842"),
      issueGenuine("gid://shopify/Order/843"),
    ]);
    assert.equal(new Set(claimed).size, 2);
    assert.equal(claimed.includes("INV-000018"), true);

    const replacedOrder = "gid://shopify/Order/844";
    const originalNumber = await issueTest(replacedOrder);
    const originalId = await invoiceId(replacedOrder);
    const originalDeleted = await deleteInvoicesByIds(shop, [originalId], {
      confirmTestInvoice: true,
    });
    assert.equal(originalDeleted[0]?.ok, true);
    const replacement = await markOrderInvoicedWithSnapshot(
      shop,
      replacedOrder,
      testSnapshot(shop, replacedOrder),
      { allowReplacement: true, correctionReason: "Replacement after test delete" },
    );
    assert.equal(replacement, originalNumber);
    assert.equal(await loadInvoiceById(shop, originalId), null);
    const staleLink = await resolveInvoiceLinkTarget(shop, replacedOrder, originalId);
    assert.equal(staleLink.status, "missing");

    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 100,
      },
    });
    assert.equal((await peek()).documentNumber, "INV-000100");
    assert.equal(await issueGenuine("gid://shopify/Order/850"), "INV-000100");
    assert.equal(await issueGenuine("gid://shopify/Order/851"), "INV-000101");
    const earlierId = await invoiceId(genuineOrders[0]!);
    await voidOrdersInvoice(shop, [genuineOrders[0]!]);
    await unmarkOrdersInvoiced(shop, [genuineOrders[0]!]);
    assert.equal(await loadInvoiceById(shop, earlierId), null);
    assert.equal((await peek()).documentNumber, "INV-000102");
  });
});

import assert from "node:assert/strict";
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

function testSnapshot(
  shop: string,
  orderGid: string,
  extras: Record<string, unknown> = {},
) {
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
    await prisma.$executeRaw`DELETE FROM "PendingGenuineInvoiceEvent" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopInvoiceNumberingMode" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderCreditNoteStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceDraftStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderPackingSlipStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderReturnStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "SalesOrderDocumentNumber" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberResetEvent" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentEventLog" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${shop}`;
  }
}

describe("isolated postgres invoice test numbering reset", { skip: !isolated }, () => {
  it("covers reset eligibility, isolated reuse, concurrency, and protected history", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoiced,
      voidOrdersInvoice,
      getLastInvoiceAllocatedSequence,
    } = await import("../app/order-invoice-status.server.ts");
    const { loadInvoiceById } = await import(
      "../app/invoice-lifecycle.server.ts"
    );
    const {
      peekNextDocumentNumber,
      validateSeriesSettingsAgainstFloor,
    } = await import("../app/transaction-number.server.ts");
    const {
      evaluateInvoiceTestReset,
      resetVerifiedTestInvoiceNumbering,
    } = await import("../app/invoice-test-number-reset.server.ts");
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );
    const { allocateSalesOrderDocumentNumber } = await import(
      "../app/sales-order-number.server.ts"
    );
    const { markOrderDraft } = await import(
      "../app/order-invoice-draft-status.server.ts"
    );
    const { markOrderPackingSlip } = await import(
      "../app/order-packing-slip-status.server.ts"
    );
    const { markOrderReturn } = await import(
      "../app/order-return-status.server.ts"
    );
    const { markOrderCreditNote } = await import(
      "../app/order-credit-note-status.server.ts"
    );

    const shop = "reset-a.myshopify.com";
    const liveShop = "reset-live.myshopify.com";
    const otherShop = "reset-b.myshopify.com";
    await cleanup(prisma, [shop, liveShop, otherShop]);

    const saveInvoiceSeries = async (
      target: string,
      updates: Record<string, unknown>,
    ) => {
      const current = await loadNumberSeriesForShop(target);
      await saveNumberSeriesForShop(target, {
        ...current,
        invoice: { ...current.invoice, prefix: "INV-", suffix: "", ...updates },
      });
    };
    await saveInvoiceSeries(shop, { startingNumber: "000001" });
    await saveInvoiceSeries(liveShop, { startingNumber: "000001" });
    await saveInvoiceSeries(otherShop, { startingNumber: "000001" });

    const peek = (target = shop) =>
      peekNextDocumentNumber(target, "invoice", {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
      });
    const issueTest = (orderGid: string, target = shop) =>
      markOrderInvoicedWithSnapshot(
        target,
        orderGid,
        testSnapshot(target, orderGid),
      );
    const issueGenuine = (orderGid: string, target = shop) =>
      markOrderInvoicedWithSnapshot(
        target,
        orderGid,
        snapshot(target, orderGid),
      );
    const invoiceId = async (orderGid: string, target = shop) =>
      (
        await prisma.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "OrderInvoiceStatus"
          WHERE shop = ${target} AND "orderGid" = ${orderGid}
          ORDER BY "invoicedAt" DESC
          LIMIT 1
        `
      )[0]!.id;
    const deleteOrder = async (orderGid: string, target = shop) => {
      await voidOrdersInvoice(target, [orderGid]);
      await unmarkOrdersInvoiced(target, [orderGid], {
        confirmTestInvoice: true,
      });
    };

    const sequential = [1, 2, 3, 4, 5].map((n) => `gid://shopify/Order/61${n}`);
    const issued: string[] = [];
    for (const orderGid of sequential) issued.push(await issueTest(orderGid));
    assert.deepEqual(issued, [
      "INV-000001",
      "INV-000002",
      "INV-000003",
      "INV-000004",
      "INV-000005",
    ]);
    assert.equal((await peek()).documentNumber, "INV-000006");

    await deleteOrder(sequential[4]!);
    assert.equal((await peek()).documentNumber, "INV-000005");
    assert.equal(await issueTest("gid://shopify/Order/615b"), "INV-000005");
    assert.equal(await issueTest("gid://shopify/Order/616"), "INV-000006");

    await deleteOrder(sequential[2]!);
    assert.equal((await peek()).documentNumber, "INV-000007");

    const liveBlocked = await evaluateInvoiceTestReset(shop);
    assert.equal(liveBlocked.eligible, false);
    assert.match(liveBlocked.reason, /live invoice/i);

    const remaining = (
      await prisma.$queryRaw<Array<{ orderGid: string }>>`
        SELECT "orderGid" FROM "OrderInvoiceStatus" WHERE shop = ${shop}
      `
    ).map((row) => row.orderGid);
    for (const orderGid of remaining) await deleteOrder(orderGid);
    const emptyCount = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n FROM "OrderInvoiceStatus" WHERE shop = ${shop}
    `;
    assert.equal(emptyCount[0]?.n, 0);
    assert.notEqual((await peek()).documentNumber, "INV-000001");

    const spoofed = await resetVerifiedTestInvoiceNumbering(shop, {
      confirmed: false,
      spoofedTestConfirmation: true,
    });
    assert.equal(spoofed.eligible, false);
    assert.match(spoofed.reason, /explicit confirmation/i);
    assert.notEqual((await peek()).documentNumber, "INV-000001");

    const eligible = await evaluateInvoiceTestReset(shop);
    assert.equal(eligible.eligible, true);
    const reset = await resetVerifiedTestInvoiceNumbering(shop, {
      confirmed: true,
    });
    assert.equal((await peek()).documentNumber, "INV-000001");
    assert.equal(reset.numberAfterReset, "INV-000001");
    assert.equal(await getLastInvoiceAllocatedSequence(shop), null);

    const historicalHighWater = await prisma.$queryRaw<
      Array<{ lastAllocatedSequence: number }>
    >`
      SELECT "lastAllocatedSequence" FROM "InvoiceNumberHighWater" WHERE shop = ${shop}
    `;
    assert.equal((historicalHighWater[0]?.lastAllocatedSequence ?? 0) >= 6, true);

    const firstAfterReset = await issueTest("gid://shopify/Order/701");
    const secondAfterReset = await issueTest("gid://shopify/Order/702");
    const thirdAfterReset = await issueTest("gid://shopify/Order/703");
    assert.deepEqual(
      [firstAfterReset, secondAfterReset, thirdAfterReset],
      ["INV-000001", "INV-000002", "INV-000003"],
    );
    await deleteOrder("gid://shopify/Order/703");
    assert.equal((await peek()).documentNumber, "INV-000003");
    assert.equal(await issueTest("gid://shopify/Order/703b"), "INV-000003");

    const oldDeletedId = (
      await prisma.$queryRaw<Array<{ documentId: string | null }>>`
        SELECT "documentId" FROM "DocumentNumberReservation"
        WHERE shop = ${shop} AND "documentNumber" = 'INV-000001'
        ORDER BY "allocatedAt" ASC
        LIMIT 1
      `
    )[0]?.documentId;
    assert.ok(oldDeletedId);
    assert.equal(await loadInvoiceById(shop, oldDeletedId!), null);
    const newId = await invoiceId("gid://shopify/Order/701");
    assert.notEqual(newId, oldDeletedId);

    const delayed = await markOrderInvoicedWithSnapshot(
      shop,
      sequential[0]!,
      testSnapshot(shop, sequential[0]!),
    ).catch((error: Error) => error.message);
    assert.match(String(delayed), /cannot recreate a deliberately deleted invoice/i);

    const reconverted = await markOrderInvoicedWithSnapshot(
      shop,
      sequential[0]!,
      testSnapshot(shop, sequential[0]!, { total: "44.00" }),
      { allowReplacement: true, correctionReason: "Explicit reconvert after reset" },
    );
    assert.equal(reconverted, "INV-000004");
    const reconvertedRow = await prisma.$queryRaw<
      Array<{ id: string; financialSnapshot: { total?: string } | null }>
    >`
      SELECT id, "financialSnapshot"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop} AND "orderGid" = ${sequential[0]!}
    `;
    assert.equal(reconvertedRow[0]?.financialSnapshot?.total, "44.00");
    assert.notEqual(reconvertedRow[0]?.id, oldDeletedId);

    for (const orderGid of [
      "gid://shopify/Order/701",
      "gid://shopify/Order/702",
      "gid://shopify/Order/703b",
      sequential[0]!,
    ]) {
      await deleteOrder(orderGid);
    }

    await saveInvoiceSeries(shop, {
      startingNumber: "000100",
      nextSequence: 4,
    });
    const customReset = await resetVerifiedTestInvoiceNumbering(shop, {
      confirmed: true,
    });
    assert.equal(customReset.numberAfterReset, "INV-000100");
    assert.equal(
      (
        await peekNextDocumentNumber(shop, "invoice", {
          prefix: "INV-",
          startingNumber: "000100",
          suffix: "",
        })
      ).documentNumber,
      "INV-000100",
    );
    assert.equal(
      await markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/801",
        testSnapshot(shop, "gid://shopify/Order/801"),
      ),
      "INV-000100",
    );
    assert.equal(
      await markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/802",
        testSnapshot(shop, "gid://shopify/Order/802"),
      ),
      "INV-000101",
    );
    await deleteOrder("gid://shopify/Order/801");
    await deleteOrder("gid://shopify/Order/802");

    await saveInvoiceSeries(shop, {
      startingNumber: "000001",
      nextSequence: 500,
    });
    assert.equal(
      await validateSeriesSettingsAgainstFloor({
        shop,
        documentType: "invoice",
        entry: {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
          nextSequence: 500,
        },
      }),
      null,
    );
    assert.equal((await peek()).documentNumber, "INV-000500");
    assert.equal(await issueTest("gid://shopify/Order/901"), "INV-000500");
    assert.equal(await issueTest("gid://shopify/Order/902"), "INV-000501");
    assert.equal(await issueTest("gid://shopify/Order/903"), "INV-000502");
    const restarted = await loadNumberSeriesForShop(shop);
    assert.equal(restarted.invoice.nextSequence, 503);

    await deleteOrder("gid://shopify/Order/901");
    await deleteOrder("gid://shopify/Order/902");
    await deleteOrder("gid://shopify/Order/903");

    await issueGenuine("gid://shopify/Order/1001", liveShop);
    const liveExists = await evaluateInvoiceTestReset(liveShop);
    assert.equal(liveExists.eligible, false);
    await deleteOrder("gid://shopify/Order/1001", liveShop);
    const genuineHistory = await evaluateInvoiceTestReset(liveShop);
    assert.equal(genuineHistory.eligible, false);
    assert.match(genuineHistory.reason, /genuine|unknown|protected/i);
    const genuineReset = await resetVerifiedTestInvoiceNumbering(liveShop, {
      confirmed: true,
    }).catch((error: Error) => error.message);
    assert.match(String(genuineReset), /genuine|unknown|protected|blocked/i);
    assert.notEqual(
      (
        await peekNextDocumentNumber(liveShop, "invoice", {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
        })
      ).documentNumber,
      "INV-000001",
    );

    await prisma.$executeRaw`
      INSERT INTO "DocumentNumberReservation" (
        id, shop, "documentType", "seriesKey", sequence, "documentNumber",
        "lifecycleStatus", generation, "allocatedAt"
      )
      VALUES (
        'unknown-hist',
        ${otherShop},
        'invoice',
        ${"INV-\u001f"},
        1,
        'INV-000001',
        'deleted',
        1,
        CURRENT_TIMESTAMP
      )
    `;
    await prisma.$executeRaw`
      INSERT INTO "DocumentNumberHighWater" (
        id, shop, "documentType", "seriesKey", "lastAllocatedSequence",
        generation, "activeLastAllocatedSequence", "createdAt", "updatedAt"
      )
      VALUES (
        'unknown-hw',
        ${otherShop},
        'invoice',
        ${"INV-\u001f"},
        1,
        1,
        1,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
    `;
    const unknown = await evaluateInvoiceTestReset(otherShop);
    assert.equal(unknown.eligible, false);
    assert.match(unknown.reason, /unknown/i);

    const otherIssued = await issueTest("gid://shopify/Order/1", otherShop);
    assert.equal(otherIssued, "INV-000002");

    const raceOrders = Array.from(
      { length: 100 },
      (_, index) => `gid://shopify/Order/c${index + 1}`,
    );
    const raced = await Promise.all(
      raceOrders.map((orderGid) => issueTest(orderGid, liveShop)),
    );
    assert.equal(new Set(raced).size, 100);

    const concurrent = await Promise.allSettled([
      resetVerifiedTestInvoiceNumbering(shop, { confirmed: true }),
      issueTest("gid://shopify/Order/race-reset"),
      saveNumberSeriesForShop(shop, {
        ...(await loadNumberSeriesForShop(shop)),
        invoice: {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
          nextSequence: 800,
        },
      }),
    ]);
    assert.equal(
      concurrent.some((row) => row.status === "fulfilled"),
      true,
    );

    const so = await allocateSalesOrderDocumentNumber(
      shop,
      "tpl",
      "gid://shopify/Order/so-reset",
      { prefix: "SO-", startingNumber: "0001", suffix: "" },
    );
    const draft = await markOrderDraft(shop, "gid://shopify/Order/draft-reset");
    const packing = await markOrderPackingSlip(shop, "gid://shopify/Order/pack-reset");
    const returned = await markOrderReturn(shop, "gid://shopify/Order/ret-reset");
    await issueTest("gid://shopify/Order/credit-reset");
    const credit = await markOrderCreditNote(shop, "gid://shopify/Order/credit-reset", {
      reason: "Independent series after reset tests",
    });
    assert.equal(String(so).startsWith("SO-"), true);
    assert.equal(String(draft).startsWith("DFT-"), true);
    assert.equal(String(packing).startsWith("PS-"), true);
    if (returned) assert.equal(String(returned).startsWith("RET-"), true);
    assert.equal(String(credit).startsWith("CN-"), true);

    const preview = await peek();
    const allocated = await issueTest("gid://shopify/Order/preview-match");
    assert.equal(allocated, preview.documentNumber);

    await saveInvoiceSeries(shop, {
      prefix: "BILL-",
      startingNumber: "000010",
      nextSequence: 10,
    });
    const padded = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "BILL-",
      startingNumber: "000010",
      suffix: "",
    });
    assert.equal(padded.documentNumber, "BILL-000010");
  });

  it("keeps reset isolated, rolls back failures, and preserves independent series", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoiced,
      unmarkOrdersInvoicedDetailed,
      voidOrdersInvoice,
    } = await import("../app/order-invoice-status.server.ts");
    const { peekNextDocumentNumber } = await import(
      "../app/transaction-number.server.ts"
    );
    const {
      evaluateInvoiceTestReset,
      resetVerifiedTestInvoiceNumbering,
    } = await import("../app/invoice-test-number-reset.server.ts");
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );
    const { allocateSalesOrderDocumentNumber } = await import(
      "../app/sales-order-number.server.ts"
    );
    const { markOrderDraft } = await import(
      "../app/order-invoice-draft-status.server.ts"
    );
    const { markOrderPackingSlip } = await import(
      "../app/order-packing-slip-status.server.ts"
    );
    const { markOrderReturn } = await import(
      "../app/order-return-status.server.ts"
    );
    const { markOrderCreditNote } = await import(
      "../app/order-credit-note-status.server.ts"
    );

    const shop = "reset-iso.myshopify.com";
    const tenantB = "reset-tenant-b.myshopify.com";
    await prisma.$executeRawUnsafe(
      `DROP TRIGGER IF EXISTS reset_verify_block ON "DocumentNumberResetEvent"`,
    );
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS reset_verify_block()`);
    await cleanup(prisma, [shop, tenantB]);

    const saveSeries = async (
      target: string,
      invoiceUpdates: Record<string, unknown>,
      extra: Record<string, Record<string, unknown>> = {},
    ) => {
      const current = await loadNumberSeriesForShop(target);
      await saveNumberSeriesForShop(target, {
        ...current,
        invoice: {
          ...current.invoice,
          prefix: "INV-",
          suffix: "",
          ...invoiceUpdates,
        },
        ...Object.fromEntries(
          Object.entries(extra).map(([moduleId, updates]) => [
            moduleId,
            { ...current[moduleId as keyof typeof current], ...updates },
          ]),
        ),
      });
    };
    await saveSeries(shop, { startingNumber: "000001", nextSequence: 1 });
    await saveSeries(tenantB, { startingNumber: "000001", nextSequence: 1 });

    const issueTest = (
      orderGid: string,
      extras: Record<string, unknown> = {},
      target = shop,
    ) =>
      markOrderInvoicedWithSnapshot(
        target,
        orderGid,
        testSnapshot(target, orderGid, extras),
      );
    const deleteOrders = async (orderGids: string[], target = shop) => {
      await voidOrdersInvoice(target, orderGids);
      await unmarkOrdersInvoiced(target, orderGids, {
        confirmTestInvoice: true,
      });
    };

    await issueTest("gid://shopify/Order/b1", {}, tenantB);
    const tenantBNextBefore = (
      await peekNextDocumentNumber(tenantB, "invoice", {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
      })
    ).documentNumber;

    const bulkOrders = [
      "gid://shopify/Order/iso1",
      "gid://shopify/Order/iso2",
      "gid://shopify/Order/iso3",
    ];
    for (const orderGid of bulkOrders) await issueTest(orderGid);
    await voidOrdersInvoice(shop, bulkOrders);
    const bulk = await unmarkOrdersInvoicedDetailed(shop, bulkOrders, {
      confirmTestInvoice: true,
    });
    assert.equal(bulk.every((row) => row.ok), true);
    const empty = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n FROM "OrderInvoiceStatus" WHERE shop = ${shop}
    `;
    assert.equal(empty[0]?.n, 0);
    const afterBulk = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "INV-",
      startingNumber: "000001",
      suffix: "",
    });
    assert.equal(afterBulk.documentNumber, "INV-000004");

    const beforeFail = await prisma.$queryRaw<
      Array<{ generation: number; nextSequence: number | null }>
    >`
      SELECT h.generation, (s."numberSeries" -> 'invoice' ->> 'nextSequence')::int AS "nextSequence"
      FROM "DocumentNumberHighWater" h
      JOIN "ShopSettings" s ON s.shop = h.shop
      WHERE h.shop = ${shop} AND h."documentType" = 'invoice'
    `;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION reset_verify_block() RETURNS trigger AS $$
      BEGIN
        IF NEW.shop = 'reset-iso.myshopify.com' THEN
          RAISE EXCEPTION 'forced reset failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(
      `DROP TRIGGER IF EXISTS reset_verify_block ON "DocumentNumberResetEvent"`,
    );
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER reset_verify_block
      BEFORE INSERT ON "DocumentNumberResetEvent"
      FOR EACH ROW EXECUTE FUNCTION reset_verify_block()
    `);
    await assert.rejects(() =>
      resetVerifiedTestInvoiceNumbering(shop, { confirmed: true }),
    );
    const afterFail = await prisma.$queryRaw<
      Array<{ generation: number; nextSequence: number | null }>
    >`
      SELECT h.generation, (s."numberSeries" -> 'invoice' ->> 'nextSequence')::int AS "nextSequence"
      FROM "DocumentNumberHighWater" h
      JOIN "ShopSettings" s ON s.shop = h.shop
      WHERE h.shop = ${shop} AND h."documentType" = 'invoice'
    `;
    assert.equal(afterFail[0]?.generation, beforeFail[0]?.generation);
    assert.equal(
      (
        await peekNextDocumentNumber(shop, "invoice", {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
        })
      ).documentNumber,
      "INV-000004",
    );
    await prisma.$executeRawUnsafe(
      `DROP TRIGGER IF EXISTS reset_verify_block ON "DocumentNumberResetEvent"`,
    );
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS reset_verify_block()`);

    const reset = await resetVerifiedTestInvoiceNumbering(shop, {
      confirmed: true,
    });
    assert.equal(reset.numberAfterReset, "INV-000001");
    assert.equal(
      (
        await peekNextDocumentNumber(tenantB, "invoice", {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
        })
      ).documentNumber,
      tenantBNextBefore,
    );

    const seriesBefore = await loadNumberSeriesForShop(shop);
    const otherBefore = {
      "sales-order": (
        await peekNextDocumentNumber(shop, "sales-order", seriesBefore["sales-order"])
      ).documentNumber,
      draft: (await peekNextDocumentNumber(shop, "draft", seriesBefore.draft))
        .documentNumber,
      "packing-slip": (
        await peekNextDocumentNumber(
          shop,
          "packing-slip",
          seriesBefore["packing-slip"],
        )
      ).documentNumber,
      return: (await peekNextDocumentNumber(shop, "return", seriesBefore.return))
        .documentNumber,
      "credit-note": (
        await peekNextDocumentNumber(
          shop,
          "credit-note",
          seriesBefore["credit-note"],
        )
      ).documentNumber,
    };

    await saveSeries(
      shop,
      { startingNumber: "000001" },
      {
        "sales-order": { nextSequence: 500 },
        draft: { nextSequence: 500 },
        "packing-slip": { nextSequence: 500 },
        return: { nextSequence: 500 },
        "credit-note": { nextSequence: 500 },
      },
    );
    const restarted = await prisma.$queryRaw<Array<{ numberSeries: unknown }>>`
      SELECT "numberSeries" FROM "ShopSettings" WHERE shop = ${shop}
    `;
    const stored = restarted[0]?.numberSeries as {
      "sales-order"?: { nextSequence?: number };
      invoice?: { nextSequence?: number };
    };
    assert.equal(stored.invoice?.nextSequence, 1);
    assert.equal(stored["sales-order"]?.nextSequence, 500);

    const so = await allocateSalesOrderDocumentNumber(
      shop,
      "tpl",
      "gid://shopify/Order/so-500",
      { prefix: "SO-", startingNumber: "0001", suffix: "" },
    );
    const draft = await markOrderDraft(shop, "gid://shopify/Order/draft-500");
    const packing = await markOrderPackingSlip(shop, "gid://shopify/Order/pack-500");
    const returned = await markOrderReturn(shop, "gid://shopify/Order/ret-500");
    await issueTest("gid://shopify/Order/cn-500");
    const credit = await markOrderCreditNote(shop, "gid://shopify/Order/cn-500", {
      reason: "Independent credit-note series",
    });
    assert.equal(String(so).includes("500"), true);
    assert.equal(String(draft).includes("500"), true);
    assert.equal(String(packing).includes("500"), true);
    if (returned) assert.equal(String(returned).includes("500"), true);
    assert.equal(String(credit).includes("500"), true);
    assert.notEqual(otherBefore["sales-order"], String(so));

    await prisma.$executeRaw`
      DELETE FROM "OrderCreditNoteStatus"
      WHERE shop = ${shop} AND "orderGid" = 'gid://shopify/Order/cn-500'
    `;
    await deleteOrders(["gid://shopify/Order/cn-500"]);
    const resetAfterManual = await resetVerifiedTestInvoiceNumbering(shop, {
      confirmed: true,
    });
    assert.equal(resetAfterManual.numberAfterReset, "INV-000001");
    const afterResetSeries = await loadNumberSeriesForShop(shop);
    assert.equal(
      (
        await peekNextDocumentNumber(
          shop,
          "sales-order",
          afterResetSeries["sales-order"],
        )
      ).sequence >= 500,
      true,
    );

    const race = await Promise.allSettled([
      resetVerifiedTestInvoiceNumbering(shop, { confirmed: true }),
      issueTest("gid://shopify/Order/race-live"),
    ]);
    const liveAfterRace = await prisma.$queryRaw<
      Array<{ documentNumber: string }>
    >`
      SELECT "documentNumber" FROM "OrderInvoiceStatus" WHERE shop = ${shop}
    `;
    assert.equal(
      new Set(liveAfterRace.map((row) => row.documentNumber)).size,
      liveAfterRace.length,
    );
    const claimed = await prisma.$queryRaw<Array<{ documentNumber: string }>>`
      SELECT "documentNumber" FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released')
    `;
    assert.equal(
      new Set(claimed.map((row) => row.documentNumber)).size,
      claimed.length,
    );
    assert.equal(
      race.some((row) => row.status === "fulfilled"),
      true,
    );

    if (liveAfterRace[0]) {
      await deleteOrders(["gid://shopify/Order/race-live"]);
    }
    const remainingLive = await prisma.$queryRaw<Array<{ orderGid: string }>>`
      SELECT "orderGid" FROM "OrderInvoiceStatus" WHERE shop = ${shop}
    `;
    if (remainingLive.length > 0) {
      await deleteOrders(remainingLive.map((row) => row.orderGid));
    }
    const eligibleAgain = await evaluateInvoiceTestReset(shop);
    if (eligibleAgain.eligible) {
      await resetVerifiedTestInvoiceNumbering(shop, { confirmed: true });
    }

    const settingsRace = await Promise.allSettled([
      saveNumberSeriesForShop(shop, {
        ...(await loadNumberSeriesForShop(shop)),
        invoice: {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
          nextSequence: 500,
        },
      }),
      issueTest("gid://shopify/Order/settings-race"),
    ]);
    assert.equal(
      settingsRace.some((row) => row.status === "fulfilled"),
      true,
    );
    const settingsLive = await prisma.$queryRaw<
      Array<{ documentNumber: string }>
    >`
      SELECT "documentNumber" FROM "OrderInvoiceStatus" WHERE shop = ${shop}
    `;
    assert.equal(
      new Set(settingsLive.map((row) => row.documentNumber)).size,
      settingsLive.length,
    );
    if (settingsLive.length > 0) {
      await deleteOrders(["gid://shopify/Order/settings-race"]);
    }

    const concurrentOrders = Array.from(
      { length: 100 },
      (_, index) => `gid://shopify/Order/bulk${index + 1}`,
    );
    const concurrentIssued = await Promise.all(
      concurrentOrders.map((orderGid) => issueTest(orderGid)),
    );
    assert.equal(new Set(concurrentIssued).size, 100);

    await saveSeries(shop, {
      prefix: "INV-",
      startingNumber: "0001",
    });
    const paddedPeek = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "INV-",
      startingNumber: "0001",
      suffix: "",
    });
    assert.match(paddedPeek.documentNumber, /^INV-\d{4,}$/);

    const invPeekBeforePrefix = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "INV-",
      startingNumber: "000001",
      suffix: "",
    });
    const liveNow = (
      await prisma.$queryRaw<Array<{ orderGid: string }>>`
        SELECT "orderGid" FROM "OrderInvoiceStatus" WHERE shop = ${shop}
      `
    ).map((row) => row.orderGid);
    if (liveNow.length > 0) await deleteOrders(liveNow);
    await saveSeries(shop, {
      prefix: "TEST-INV-",
      startingNumber: "000001",
      nextSequence: 1,
    });
    assert.equal(
      (
        await peekNextDocumentNumber(shop, "invoice", {
          prefix: "TEST-INV-",
          startingNumber: "000001",
          suffix: "",
        })
      ).documentNumber,
      "TEST-INV-000001",
    );
    assert.equal(
      await issueTest("gid://shopify/Order/test-prefix"),
      "TEST-INV-000001",
    );
    await deleteOrders(["gid://shopify/Order/test-prefix"]);
    await saveSeries(shop, {
      prefix: "INV-",
      startingNumber: "000001",
    });
    const invPeekAfterPrefix = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "INV-",
      startingNumber: "000001",
      suffix: "",
    });
    assert.equal(
      invPeekAfterPrefix.sequence >= invPeekBeforePrefix.sequence,
      true,
    );
    assert.notEqual(invPeekAfterPrefix.documentNumber, "INV-000001");

    await issueTest("gid://shopify/Order/paid-test", {
      issuePaidAmount: "12.10",
      issueFinancialStatus: "PAID",
    });
    await deleteOrders(["gid://shopify/Order/paid-test"]);
    const paidBlocked = await evaluateInvoiceTestReset(shop);
    assert.equal(paidBlocked.eligible, false);
    assert.match(paidBlocked.reason, /protected payment|refund|genuine|unknown/i);
  });
});

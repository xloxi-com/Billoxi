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

  });

  it("keeps credit notes, replacement invoices, and 100-request issuance stable", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      voidOrdersInvoice,
      unmarkOrdersInvoiced,
    } = await import("../app/order-invoice-status.server.ts");
    const { restoreArchivedInvoices } = await import(
      "../app/invoice-lifecycle.server.ts"
    );
    const { markOrderCreditNote } = await import(
      "../app/order-credit-note-status.server.ts"
    );
    const { peekNextDocumentNumber } = await import(
      "../app/transaction-number.server.ts"
    );
    const { validateSeriesSettingsAgainstFloor } = await import(
      "../app/transaction-number.server.ts"
    );

    const shop = "lifecycle-b.myshopify.com";
    const otherShop = "lifecycle-c.myshopify.com";
    const orderGid = "gid://shopify/Order/1030";
    await prisma.$executeRaw`DELETE FROM "OrderCreditNoteStatus" WHERE shop IN (${shop}, ${otherShop})`;
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceStatus" WHERE shop IN (${shop}, ${otherShop})`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop IN (${shop}, ${otherShop})`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop IN (${shop}, ${otherShop})`;
    await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop IN (${shop}, ${otherShop})`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop IN (${shop}, ${otherShop})`;

    const snapshot = (targetShop: string, gid: string) => ({
      version: 1,
      shop: targetShop,
      orderGid: gid,
      total: "680.50",
      currencyCode: "EUR",
      lineItems: [],
    });

    const issued: string[] = [];
    for (let index = 1; index <= 4; index += 1) {
      issued.push(
        await markOrderInvoicedWithSnapshot(
          shop,
          `gid://shopify/Order/40${index}`,
          snapshot(shop, `gid://shopify/Order/40${index}`),
        ),
      );
    }
    await markOrderInvoicedWithSnapshot(
      shop,
      orderGid,
      snapshot(shop, orderGid),
    );

    const connectionSamples: number[] = [];
    const started = Date.now();
    const hundredDifferent = Promise.all(
      Array.from({ length: 100 }, (_, index) => {
        const gid = `gid://shopify/Order/9${String(index).padStart(3, "0")}`;
        return markOrderInvoicedWithSnapshot(shop, gid, snapshot(shop, gid));
      }),
    );
    const sampler = (async () => {
      for (let i = 0; i < 8; i += 1) {
        const rows = await prisma.$queryRaw<Array<{ n: number }>>`
          SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
        `;
        connectionSamples.push(rows[0]?.n ?? 0);
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    })();
    const differentNumbers = await hundredDifferent;
    await sampler;
    const differentMs = Date.now() - started;
    assert.equal(new Set(differentNumbers).size, 100);

    const sameStarted = Date.now();
    const hundredSame = await Promise.all(
      Array.from({ length: 100 }, () =>
        markOrderInvoicedWithSnapshot(
          shop,
          "gid://shopify/Order/9100",
          snapshot(shop, "gid://shopify/Order/9100"),
        ),
      ),
    );
    const sameMs = Date.now() - sameStarted;
    assert.equal(new Set(hundredSame).size, 1);

    const raceStarted = Date.now();
    const race = await Promise.all([
      markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/9101",
        snapshot(shop, "gid://shopify/Order/9101"),
      ),
      markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/9101",
        snapshot(shop, "gid://shopify/Order/9101"),
        { allowReplacement: true },
      ),
    ]);
    assert.equal(new Set(race).size, 1);
    const raceMs = Date.now() - raceStarted;

    const settingsRace = await Promise.allSettled([
      validateSeriesSettingsAgainstFloor({
        shop,
        documentType: "invoice",
        entry: {
          prefix: "INV-",
          startingNumber: "0001",
          suffix: "",
          nextSequence: 1,
        },
      }),
      markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/9102",
        snapshot(shop, "gid://shopify/Order/9102"),
      ),
    ]);
    assert.equal(settingsRace[0]?.status, "fulfilled");
    assert.equal(
      (settingsRace[0] as PromiseFulfilledResult<string | null>).value != null,
      true,
    );
    assert.equal(settingsRace[1]?.status, "fulfilled");

    await voidOrdersInvoice(shop, [orderGid]);
    const originalCredit = await markOrderCreditNote(shop, orderGid, {
      reason: "should fail because voided",
    }).catch((error: Error) => error.message);
    assert.match(String(originalCredit), /Voided invoices cannot create a credit note/);

    const creditedOrder = "gid://shopify/Order/9200";
    const creditedInvoice = await markOrderInvoicedWithSnapshot(
      shop,
      creditedOrder,
      snapshot(shop, creditedOrder),
    );
    const creditedInvoiceId = (
      await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "OrderInvoiceStatus"
        WHERE shop = ${shop} AND "documentNumber" = ${creditedInvoice}
      `
    )[0]!.id;
    const partial = await markOrderCreditNote(shop, creditedOrder, {
      invoiceId: creditedInvoiceId,
      amount: "100.00",
      reason: "Partial credit",
    });
    const blockedReplacement = await markOrderInvoicedWithSnapshot(
      shop,
      creditedOrder,
      snapshot(shop, creditedOrder),
      { allowReplacement: true },
    );
    assert.equal(blockedReplacement, creditedInvoice);
    const full = await markOrderCreditNote(shop, creditedOrder, {
      invoiceId: creditedInvoiceId,
      reason: "Remaining credit",
    });
    assert.notEqual(partial, full);
    const duplicateFull = await markOrderCreditNote(shop, creditedOrder, {
      invoiceId: creditedInvoiceId,
      reason: "Duplicate full credit",
    });
    assert.equal(duplicateFull, full);
    await assert.rejects(() =>
      markOrderCreditNote(shop, creditedOrder, {
        invoiceId: creditedInvoiceId,
        amount: "1.00",
      }),
    );

    const replacement = await markOrderInvoicedWithSnapshot(
      shop,
      creditedOrder,
      snapshot(shop, creditedOrder),
      { allowReplacement: true, correctionReason: "Fully credited" },
    );
    assert.notEqual(replacement, creditedInvoice);
    const replacementId = (
      await prisma.$queryRaw<Array<{ id: string; replacesInvoiceId: string | null }>>`
        SELECT id, "replacesInvoiceId" FROM "OrderInvoiceStatus"
        WHERE shop = ${shop} AND "documentNumber" = ${replacement}
      `
    )[0]!;
    assert.equal(replacementId.replacesInvoiceId, creditedInvoiceId);
    const replacementCredit = await markOrderCreditNote(shop, creditedOrder, {
      invoiceId: replacementId.id,
      reason: "Replacement credit",
    });
    const originalNotes = await prisma.$queryRaw<
      Array<{ invoiceId: string; documentNumber: string }>
    >`
      SELECT "invoiceId", "documentNumber"
      FROM "OrderCreditNoteStatus"
      WHERE shop = ${shop} AND "invoiceId" = ${creditedInvoiceId}
    `;
    const replacementNotes = await prisma.$queryRaw<
      Array<{ invoiceId: string }>
    >`
      SELECT "invoiceId" FROM "OrderCreditNoteStatus"
      WHERE shop = ${shop} AND "documentNumber" = ${replacementCredit}
    `;
    assert.equal(originalNotes.every((row) => row.invoiceId === creditedInvoiceId), true);
    assert.equal(replacementNotes[0]?.invoiceId, replacementId.id);

    await unmarkOrdersInvoiced(shop, [creditedOrder]);
    const archived = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "OrderInvoiceStatus"
      WHERE shop = ${shop} AND "orderGid" = ${creditedOrder} AND "archivedAt" IS NOT NULL
    `;
    const restoreRace = await Promise.all(
      archived.map((row) => restoreArchivedInvoices(shop, [row.id])),
    );
    assert.equal(restoreRace.flat().some((row) => row.ok), true);

    const other = await markOrderCreditNote(otherShop, creditedOrder, {
      invoiceId: creditedInvoiceId,
    }).catch((error: Error) => error.message);
    assert.match(String(other), /invoice|Invoice|not found|Create an invoice/i);

    const next = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "INV-",
      startingNumber: "0001",
      suffix: "",
    });
    const liveMax = await prisma.$queryRaw<Array<{ maxSeq: number | null }>>`
      SELECT MAX(sequence) AS "maxSeq" FROM "OrderInvoiceStatus" WHERE shop = ${shop}
    `;
    assert.equal(next.sequence, (liveMax[0]?.maxSeq ?? 0) + 1);

    const afterConnections = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
    `;
    console.log(
      JSON.stringify({
        differentMs,
        sameMs,
        raceMs,
        maxConnectionsDuringBurst: Math.max(...connectionSamples, 0),
        connectionsAfter: afterConnections[0]?.n ?? 0,
      }),
    );

  });

  it("keeps the mandatory invoice fixture continuous through replacement and restore", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      voidOrdersInvoice,
      unmarkOrdersInvoiced,
      ensureInvoiceDocumentNumbers,
    } = await import("../app/order-invoice-status.server.ts");
    const { restoreArchivedInvoices } = await import(
      "../app/invoice-lifecycle.server.ts"
    );
    const { peekNextDocumentNumber } = await import(
      "../app/transaction-number.server.ts"
    );
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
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

    const shop = "lifecycle-fixture.myshopify.com";
    await prisma.$executeRaw`DELETE FROM "OrderCreditNoteStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceDraftStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderPackingSlipStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderReturnStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${shop}`;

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

    const snapshot = (orderGid: string) => ({
      version: 1,
      shop,
      orderGid,
      total: "680.50",
      currencyCode: "EUR",
      lineItems: [],
    });
    const issued: string[] = [];
    for (let index = 1; index <= 4; index += 1) {
      const orderGid = `gid://shopify/Order/50${index}`;
      issued.push(
        await markOrderInvoicedWithSnapshot(shop, orderGid, snapshot(orderGid)),
      );
    }
    const original = issued[3]!;
    const originalOrder = "gid://shopify/Order/504";
    const peekInvoice = () =>
      peekNextDocumentNumber(shop, "invoice", {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
      });
    const nextBefore = await peekInvoice();
    assert.equal(nextBefore.sequence, issued.length + 1);

    await unmarkOrdersInvoiced(shop, [originalOrder]);
    const archiveOnly = await markOrderInvoicedWithSnapshot(
      shop,
      originalOrder,
      snapshot(originalOrder),
    );
    assert.equal(archiveOnly, original);
    await restoreArchivedInvoices(
      shop,
      (
        await prisma.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "OrderInvoiceStatus"
          WHERE shop = ${shop} AND "orderGid" = ${originalOrder}
        `
      ).map((row) => row.id),
    );

    await voidOrdersInvoice(shop, [originalOrder]);
    await unmarkOrdersInvoiced(shop, [originalOrder]);
    const webhookReplay = await markOrderInvoicedWithSnapshot(
      shop,
      originalOrder,
      snapshot(originalOrder),
    );
    assert.equal(webhookReplay, original);
    const replacement = await markOrderInvoicedWithSnapshot(
      shop,
      originalOrder,
      snapshot(originalOrder),
      { allowReplacement: true, correctionReason: "Original invoice voided" },
    );
    assert.notEqual(replacement, original);
    const nextAfterReplacement = await peekInvoice();
    assert.equal(nextAfterReplacement.sequence, nextBefore.sequence + 1);

    const originalRow = (
      await prisma.$queryRaw<
        Array<{ id: string; documentNumber: string; voidedAt: Date | null }>
      >`
        SELECT id, "documentNumber", "voidedAt"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "orderGid" = ${originalOrder}
          AND "documentNumber" = ${original}
      `
    )[0]!;
    const restored = await restoreArchivedInvoices(shop, [originalRow.id]);
    assert.equal(restored[0]?.ok, true);
    const originalAfter = (
      await prisma.$queryRaw<
        Array<{ documentNumber: string; voidedAt: Date | null }>
      >`
        SELECT "documentNumber", "voidedAt"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop} AND id = ${originalRow.id}
      `
    )[0]!;
    assert.equal(originalAfter.documentNumber, original);
    assert.equal(Boolean(originalAfter.voidedAt), true);
    const nextAfterRestore = await peekInvoice();
    assert.equal(nextAfterRestore.sequence, nextAfterReplacement.sequence);

    const beforePrint = await peekInvoice();
    await ensureInvoiceDocumentNumbers(shop, [originalOrder]);
    const afterPrint = await peekInvoice();
    assert.equal(afterPrint.sequence, beforePrint.sequence);

    const draft = await markOrderDraft(shop, "gid://shopify/Order/draft-1");
    const packing = await markOrderPackingSlip(shop, "gid://shopify/Order/pack-1");
    const returned = await markOrderReturn(shop, "gid://shopify/Order/ret-1");
    const creditInvoiceOrder = "gid://shopify/Order/501";
    const credit = await markOrderCreditNote(shop, creditInvoiceOrder, {
      reason: "Fixture credit",
    });
    assert.equal(Boolean(draft), true);
    assert.equal(Boolean(packing), true);
    assert.equal(Boolean(credit), true);
    const reservations = await prisma.$queryRaw<
      Array<{ documentType: string; documentNumber: string }>
    >`
      SELECT "documentType", "documentNumber"
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
        AND "documentNumber" IN (${draft}, ${packing}, ${credit})
    `;
    assert.equal(
      reservations.map((row) => row.documentType).sort().join(","),
      "credit-note,draft,packing-slip",
    );
    if (returned) {
      const returnReservation = await prisma.$queryRaw<Array<{ documentType: string }>>`
        SELECT "documentType"
        FROM "DocumentNumberReservation"
        WHERE shop = ${shop}
          AND "documentType" = 'return'
          AND "documentNumber" = ${returned}
      `;
      assert.equal(returnReservation[0]?.documentType, "return");
    }
  });

  it("keeps every document series continuous after reset, prefix change, and tenant isolation", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const { allocateSalesOrderDocumentNumber } = await import(
      "../app/sales-order-number.server.ts"
    );
    const { markOrderDraft } = await import(
      "../app/order-invoice-draft-status.server.ts"
    );
    const { resetDraftOrderNumbersSync } = await import(
      "../app/draft-order-number-sync.server.ts"
    );
    const { markOrderPackingSlip } = await import(
      "../app/order-packing-slip-status.server.ts"
    );
    const { markOrderReturn } = await import(
      "../app/order-return-status.server.ts"
    );
    const { markOrderInvoicedWithSnapshot } = await import(
      "../app/order-invoice-status.server.ts"
    );
    const { markOrderCreditNote } = await import(
      "../app/order-credit-note-status.server.ts"
    );
    const { peekNextDocumentNumber } = await import(
      "../app/transaction-number.server.ts"
    );
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );

    const shop = "lifecycle-series.myshopify.com";
    const otherShop = "lifecycle-series-b.myshopify.com";
    for (const target of [shop, otherShop]) {
      await prisma.$executeRaw`DELETE FROM "OrderCreditNoteStatus" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "OrderInvoiceStatus" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "OrderInvoiceDraftStatus" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "OrderPackingSlipStatus" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "OrderReturnStatus" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "SalesOrderDocumentNumber" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "SalesOrderNumberCounter" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop = ${target}`;
      await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${target}`;
    }

    const numbering = {
      prefix: "SO-",
      startingNumber: "0001",
      suffix: "",
    };
    const firstSo = await allocateSalesOrderDocumentNumber(
      shop,
      "default",
      "gid://shopify/Order/so-1",
      numbering,
    );
    const secondSo = await allocateSalesOrderDocumentNumber(
      shop,
      "default",
      "gid://shopify/Order/so-2",
      numbering,
    );
    const otherSo = await allocateSalesOrderDocumentNumber(
      otherShop,
      "default",
      "gid://shopify/Order/so-1",
      numbering,
    );
    assert.equal(firstSo, "SO-0001");
    assert.equal(secondSo, "SO-0002");
    assert.equal(otherSo, "SO-0001");

    const draft = await markOrderDraft(shop, "gid://shopify/Order/draft-reset");
    assert.equal(draft, "DFT-0001");
    await resetDraftOrderNumbersSync(shop);
    const draftAfterReset = await markOrderDraft(
      shop,
      "gid://shopify/Order/draft-reset",
    );
    assert.equal(draftAfterReset, "DFT-0002");

    const packing = await markOrderPackingSlip(shop, "gid://shopify/Order/pack-reset");
    await saveNumberSeriesForShop(shop, await loadNumberSeriesForShop(shop));
    await prisma.$executeRaw`
      UPDATE "ShopSettings"
      SET "returnOrderNumbersSyncedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop}
    `;
    const returned = await markOrderReturn(shop, "gid://shopify/Order/ret-reset");
    assert.equal(Boolean(packing), true);
    assert.equal(Boolean(returned), true);

    const snapshot = {
      version: 1,
      shop,
      orderGid: "gid://shopify/Order/inv-prefix",
      total: "10.00",
      currencyCode: "EUR",
      lineItems: [],
    };
    const invoice = await markOrderInvoicedWithSnapshot(
      shop,
      snapshot.orderGid,
      snapshot,
    );
    const credit = await markOrderCreditNote(shop, snapshot.orderGid, {
      reason: "Series credit",
    });
    assert.equal(Boolean(invoice), true);
    assert.equal(Boolean(credit), true);

    const series = await loadNumberSeriesForShop(shop);
    await saveNumberSeriesForShop(shop, {
      ...series,
      invoice: {
        ...series.invoice,
        prefix: "BILL-",
        startingNumber: "000001",
        suffix: "",
      },
    });
    const nextInvoice = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "BILL-",
      startingNumber: "000001",
      suffix: "",
    });
    assert.equal(nextInvoice.documentNumber.startsWith("BILL-"), true);
    const originalInvoice = (
      await prisma.$queryRaw<Array<{ documentNumber: string }>>`
        SELECT "documentNumber"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop} AND "orderGid" = ${snapshot.orderGid}
      `
    )[0];
    assert.equal(originalInvoice?.documentNumber, invoice);

    const types = await prisma.$queryRaw<Array<{ documentType: string }>>`
      SELECT DISTINCT "documentType"
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
      ORDER BY "documentType"
    `;
    assert.deepEqual(
      types.map((row) => row.documentType),
      ["credit-note", "draft", "invoice", "packing-slip", "return", "sales-order"],
    );
  });
});

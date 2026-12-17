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

function adminWithOrderTest(flag: boolean | null) {
  return {
    graphql: async () =>
      new Response(
        JSON.stringify({
          data: {
            order:
              flag === null
                ? null
                : { id: "gid://shopify/Order/x", test: flag },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  };
}

describe(
  "isolated postgres invoice LIVE/TEST numbering isolation",
  { skip: !isolated },
  () => {
    it("gates genuine issuance, preserves live sequence, and protects test documents", async () => {
      const prisma = (await import("../app/db.server.ts")).default;
      const {
        markOrderInvoicedWithSnapshot,
        getLastInvoiceAllocatedSequence,
      } = await import("../app/order-invoice-status.server.ts");
      const { peekNextDocumentNumber } = await import(
        "../app/transaction-number.server.ts"
      );
      const {
        evaluateInvoiceTestReset,
        openInvoiceTestNumberingScope,
        resetVerifiedTestInvoiceNumbering,
      } = await import("../app/invoice-test-number-reset.server.ts");
      const {
        assertInvoiceIssuanceAllowed,
        getInvoiceNumberingMode,
        returnToLiveInvoiceNumberingMode,
        isTestScopedInvoice,
        countPendingGenuineInvoiceEvents,
        TEST_INVOICE_BANNER,
      } = await import("../app/invoice-numbering-mode.server.ts");
      const { InvoiceIssuanceError } = await import(
        "../app/invoice-financial-snapshot.ts"
      );
      const { sendDocumentEmail } = await import("../app/send-email.server.ts");
      const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
        "../app/shop-settings.server.ts"
      );

      const shop = "mode-isolation.myshopify.com";
      await cleanup(prisma, [shop]);
      await saveNumberSeriesForShop(shop, {
        ...(await loadNumberSeriesForShop(shop)),
        invoice: {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
          entryMode: "auto",
          nextSequence: 1,
        },
        "sales-order": {
          prefix: "SO-",
          startingNumber: "000001",
          suffix: "",
          entryMode: "auto",
          nextSequence: 1,
        },
        draft: {
          prefix: "DFT-",
          startingNumber: "000001",
          suffix: "",
          entryMode: "auto",
          nextSequence: 1,
        },
        return: {
          prefix: "RET-",
          startingNumber: "000001",
          suffix: "",
          entryMode: "auto",
          nextSequence: 1,
        },
        "credit-note": {
          prefix: "CN-",
          startingNumber: "000001",
          suffix: "",
          entryMode: "auto",
          nextSequence: 1,
        },
        "packing-slip": {
          prefix: "PS-",
          startingNumber: "000001",
          suffix: "",
          entryMode: "auto",
          nextSequence: 1,
        },
      });

      // Seed protected live history INV-000001..000006 → next live is INV-000007.
      for (let i = 1; i <= 6; i += 1) {
        const orderGid = `gid://shopify/Order/live-${i}`;
        assert.equal(
          await markOrderInvoicedWithSnapshot(
            shop,
            orderGid,
            snapshot(shop, orderGid, {
              shopifyTestOrder: false,
              issuePaidAmount: "12.10",
              issueFinancialStatus: "PAID",
            }),
          ),
          `INV-${String(i).padStart(6, "0")}`,
        );
      }
      assert.equal(await getLastInvoiceAllocatedSequence(shop), 6);
      assert.equal(
        (
          await peekNextDocumentNumber(
            shop,
            "invoice",
            (await loadNumberSeriesForShop(shop)).invoice,
          )
        ).documentNumber,
        "INV-000007",
      );

      // Capture a live INV-000001 id before clearing live rows.
      const liveInv000001Before = await prisma.$queryRaw<
        Array<{ id: string }>
      >`
        SELECT id
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "documentNumber" = 'INV-000001'
        LIMIT 1
      `;
      const preservedLiveInvoiceId = liveInv000001Before[0]?.id || null;

      // Clear live invoice rows while keeping permanent reservations + high-water
      // (Shopravi-style: no live invoices remain, protected history is sealed).
      await prisma.$executeRaw`
        DELETE FROM "OrderInvoiceStatus" WHERE shop = ${shop}
      `;
      await prisma.$executeRaw`
        UPDATE "DocumentNumberReservation"
        SET "shopifyTestOrder" = FALSE, "protectedFinancialHistory" = TRUE
        WHERE shop = ${shop}
          AND "documentType" = 'invoice'
      `;

      const otherSeriesBefore = await loadNumberSeriesForShop(shop);

      const blocked = await evaluateInvoiceTestReset(shop);
      assert.equal(blocked.eligible, false);
      assert.equal(blocked.canOpenTestScope, true);

      // Open INV- test scope on the same prefix.
      const opened = await openInvoiceTestNumberingScope(shop, {
        confirmed: true,
      });
      assert.equal(opened.testScopeActive, true);
      assert.equal(await getInvoiceNumberingMode(shop), "test");
      assert.equal(
        (
          await peekNextDocumentNumber(
            shop,
            "invoice",
            (await loadNumberSeriesForShop(shop)).invoice,
          )
        ).documentNumber,
        "INV-000001",
      );

      // Permanent live high-water remains sealed at 6.
      const sealedHw = await prisma.$queryRaw<
        Array<{ lastAllocatedSequence: number }>
      >`
        SELECT "lastAllocatedSequence"
        FROM "DocumentNumberHighWater"
        WHERE shop = ${shop} AND "documentType" = 'invoice'
        LIMIT 1
      `;
      assert.equal(sealedHw[0]?.lastAllocatedSequence, 6);

      // Reset eligible empty test scope → INV-000001.
      const reset = await resetVerifiedTestInvoiceNumbering(shop, {
        confirmed: true,
      });
      assert.equal(reset.testScopeActive, true);
      assert.equal(
        (
          await peekNextDocumentNumber(
            shop,
            "invoice",
            (await loadNumberSeriesForShop(shop)).invoice,
          )
        ).documentNumber,
        "INV-000001",
      );

      // Verified test orders consume test sequence only.
      await assertInvoiceIssuanceAllowed({
        shop,
        orderGid: "gid://shopify/Order/test-1",
        admin: adminWithOrderTest(true),
        automatic: false,
        clientClaimedTestOrder: false,
      });
      assert.equal(
        await markOrderInvoicedWithSnapshot(
          shop,
          "gid://shopify/Order/test-1",
          testSnapshot(shop, "gid://shopify/Order/test-1"),
        ),
        "INV-000001",
      );
      assert.equal(
        await markOrderInvoicedWithSnapshot(
          shop,
          "gid://shopify/Order/test-2",
          testSnapshot(shop, "gid://shopify/Order/test-2"),
        ),
        "INV-000002",
      );

      // Permanent live high-water stays at 6.
      const hw = await prisma.$queryRaw<
        Array<{ lastAllocatedSequence: number; activeLastAllocatedSequence: number | null }>
      >`
        SELECT "lastAllocatedSequence", "activeLastAllocatedSequence"
        FROM "DocumentNumberHighWater"
        WHERE shop = ${shop} AND "documentType" = 'invoice'
        LIMIT 1
      `;
      assert.equal(hw[0]?.lastAllocatedSequence, 6);
      assert.equal(hw[0]?.activeLastAllocatedSequence, 2);

      // Genuine manual issuance blocked.
      await assert.rejects(
        () =>
          assertInvoiceIssuanceAllowed({
            shop,
            orderGid: "gid://shopify/Order/genuine-manual",
            admin: adminWithOrderTest(false),
            automatic: false,
            clientClaimedTestOrder: true,
          }),
        (error: unknown) =>
          error instanceof InvoiceIssuanceError &&
          error.code === "genuine-blocked-in-test-mode",
      );

      // Spoofed client test flag rejected for unknown Order.test.
      await assert.rejects(
        () =>
          assertInvoiceIssuanceAllowed({
            shop,
            orderGid: "gid://shopify/Order/unknown",
            admin: adminWithOrderTest(null),
            automatic: false,
            clientClaimedTestOrder: true,
          }),
        (error: unknown) =>
          error instanceof InvoiceIssuanceError &&
          error.code === "genuine-blocked-in-test-mode",
      );

      // Genuine paid webhook deferred — pending preserved.
      await assert.rejects(
        () =>
          assertInvoiceIssuanceAllowed({
            shop,
            orderGid: "gid://shopify/Order/genuine-paid",
            admin: adminWithOrderTest(false),
            automatic: true,
            source: "orders-paid",
            clientClaimedTestOrder: false,
          }),
        (error: unknown) =>
          error instanceof InvoiceIssuanceError &&
          error.code === "genuine-deferred-in-test-mode",
      );
      assert.equal(await countPendingGenuineInvoiceEvents(shop), 1);

      // Test documents identifiable; customer email blocked.
      assert.equal(
        await isTestScopedInvoice({
          shop,
          orderGid: "gid://shopify/Order/test-1",
          documentNumber: "INV-000001",
        }),
        true,
      );
      assert.equal(TEST_INVOICE_BANNER.includes("TEST INVOICE"), true);
      const email = await sendDocumentEmail({
        admin: adminWithOrderTest(true),
        shop,
        orderId: "gid://shopify/Order/test-1",
        documentKind: "invoice",
        toEmail: "customer@example.com",
        documentNumber: "INV-000001",
        orderName: "#1001",
        customerName: "Test",
        total: "12.10",
        currency: "EUR",
      });
      assert.equal(email.ok, false);
      if (!email.ok) {
        assert.match(email.error, /Test invoices cannot be emailed/i);
      }

      // Re-materialize a sealed live INV-000001 row so display numbers collide
      // across scopes while IDs remain distinct.
      const testInv000001 = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "documentNumber" = 'INV-000001'
          AND COALESCE("numberingScope", 'live') = 'test'
        LIMIT 1
      `;
      assert.ok(testInv000001[0]?.id);
      await prisma.$executeRaw`
        INSERT INTO "OrderInvoiceStatus" (
          id, shop, "orderGid", "invoicedAt", sequence, "documentNumber",
          "lifecycleStatus", "numberingScope", "createdAt", "updatedAt"
        )
        VALUES (
          ${preservedLiveInvoiceId || "preserved-live-inv-000001"},
          ${shop},
          'gid://shopify/Order/live-1-archived',
          CURRENT_TIMESTAMP,
          1,
          'INV-000001',
          'issued',
          'live',
          CURRENT_TIMESTAMP,
          CURRENT_TIMESTAMP
        )
      `;
      const bothScopes = await prisma.$queryRaw<
        Array<{ id: string; numberingScope: string }>
      >`
        SELECT id, "numberingScope"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "documentNumber" = 'INV-000001'
        ORDER BY "numberingScope" ASC
      `;
      assert.equal(bothScopes.length, 2);
      assert.deepEqual(
        bothScopes.map((row) => row.numberingScope).sort(),
        ["live", "test"],
      );
      assert.notEqual(bothScopes[0]!.id, bothScopes[1]!.id);

      // Concurrent mode switch + peek stay consistent.
      await Promise.all([
        returnToLiveInvoiceNumberingMode(shop),
        peekNextDocumentNumber(
          shop,
          "invoice",
          (await loadNumberSeriesForShop(shop)).invoice,
        ),
      ]);
      assert.equal(await getInvoiceNumberingMode(shop), "live");
      const liveNext = await peekNextDocumentNumber(
        shop,
        "invoice",
        (await loadNumberSeriesForShop(shop)).invoice,
      );
      assert.equal(liveNext.documentNumber, "INV-000007");
      assert.equal(await getLastInvoiceAllocatedSequence(shop), 6);

      // Pending genuine events still available for reconciliation.
      assert.equal(await countPendingGenuineInvoiceEvents(shop), 1);

      // Other five document series unchanged.
      const otherSeriesAfter = await loadNumberSeriesForShop(shop);
      for (const key of [
        "sales-order",
        "draft",
        "return",
        "credit-note",
        "packing-slip",
      ] as const) {
        assert.equal(
          otherSeriesAfter[key].prefix,
          otherSeriesBefore[key].prefix,
        );
        assert.equal(
          otherSeriesAfter[key].startingNumber,
          otherSeriesBefore[key].startingNumber,
        );
      }

      // Failed reset confirmation rolls back (no mode flip / no generation bump).
      await openInvoiceTestNumberingScope(shop, { confirmed: true });
      const genBefore = await prisma.$queryRaw<Array<{ generation: number }>>`
        SELECT generation FROM "DocumentNumberHighWater"
        WHERE shop = ${shop} AND "documentType" = 'invoice' LIMIT 1
      `;
      const failed = await resetVerifiedTestInvoiceNumbering(shop, {
        confirmed: false,
      });
      assert.equal(failed.eligible, false);
      const genAfter = await prisma.$queryRaw<Array<{ generation: number }>>`
        SELECT generation FROM "DocumentNumberHighWater"
        WHERE shop = ${shop} AND "documentType" = 'invoice' LIMIT 1
      `;
      assert.equal(genAfter[0]?.generation, genBefore[0]?.generation);

      // Eligibility still reports for Shopravi-style INV- test scope.
      const eligibility = await evaluateInvoiceTestReset(shop);
      assert.equal(eligibility.prefix, "INV-");

      await cleanup(prisma, [shop]);
    });
  },
);

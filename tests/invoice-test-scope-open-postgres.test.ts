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
    await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberResetEvent" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentEventLog" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${shop}`;
  }
}

describe("isolated postgres INV- test numbering scope", { skip: !isolated }, () => {
  it("opens an empty INV- test scope without classifying unknown or protected history as tests", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoiced,
      voidOrdersInvoice,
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
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );

    const shop = "scope-open.myshopify.com";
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
    });

    const deleteOrder = async (orderGid: string) => {
      await voidOrdersInvoice(shop, [orderGid]);
      await unmarkOrdersInvoiced(shop, [orderGid], {
        confirmTestInvoice: true,
      });
    };

    // Mixed history: unknown + protected payment — must not be classified as tests.
    assert.equal(
      await markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/scope-1",
        snapshot(shop, "gid://shopify/Order/scope-1", {
          shopifyTestOrder: true,
        }),
      ),
      "INV-000001",
    );
    assert.equal(
      await markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/scope-2",
        snapshot(shop, "gid://shopify/Order/scope-2", {
          issuePaidAmount: "12.10",
          issueFinancialStatus: "PAID",
          shopifyTestOrder: true,
        }),
      ),
      "INV-000002",
    );
    await deleteOrder("gid://shopify/Order/scope-1");
    await deleteOrder("gid://shopify/Order/scope-2");

    await prisma.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET "shopifyTestOrder" = NULL, "protectedFinancialHistory" = NULL
      WHERE shop = ${shop}
        AND "documentNumber" = 'INV-000001'
    `;
    await prisma.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET "protectedFinancialHistory" = TRUE
      WHERE shop = ${shop}
        AND "documentNumber" = 'INV-000002'
    `;

    const blocked = await evaluateInvoiceTestReset(shop);
    assert.equal(blocked.eligible, false);
    assert.equal(blocked.canOpenTestScope, true);
    assert.equal(blocked.testScopeActive, false);
    assert.match(blocked.reason, /unknown|protected/i);

    await assert.rejects(
      () => resetVerifiedTestInvoiceNumbering(shop, { confirmed: true }),
      /unknown|protected|genuine|blocked/i,
    );

    const opened = await openInvoiceTestNumberingScope(shop, {
      confirmed: true,
    });
    assert.equal(opened.testScopeActive, true);
    assert.equal(opened.generation > 1, true);
    assert.equal(opened.currentNextNumber, "INV-000001");
    assert.equal(opened.lastAllocatedNumber, null);
    assert.equal(opened.eligible, true);
    assert.equal(opened.canOpenTestScope, false);

    // Sealed history still present; evidence flags unchanged (not forced to test).
    const sealed = await prisma.$queryRaw<
      Array<{
        documentNumber: string;
        shopifyTestOrder: boolean | null;
        generation: number;
      }>
    >`
      SELECT "documentNumber", "shopifyTestOrder", generation
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
      ORDER BY "documentNumber"
    `;
    assert.equal(sealed.length, 2);
    assert.equal(sealed.every((row) => row.generation === 1), true);
    assert.equal(
      sealed.find((row) => row.documentNumber === "INV-000001")
        ?.shopifyTestOrder,
      null,
    );
    assert.equal(
      sealed.find((row) => row.documentNumber === "INV-000002")
        ?.shopifyTestOrder,
      true,
    );

    const peek = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "INV-",
      startingNumber: "000001",
      suffix: "",
    });
    assert.equal(peek.documentNumber, "INV-000001");
    assert.equal(peek.lastAllocatedSequence, null);
    assert.equal(await getLastInvoiceAllocatedSequence(shop), null);

    // Fresh test allocations reuse INV-000001 in the isolated scope.
    assert.equal(
      await markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/scope-new-1",
        snapshot(shop, "gid://shopify/Order/scope-new-1", {
          shopifyTestOrder: true,
        }),
      ),
      "INV-000001",
    );
    assert.equal(
      await markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/scope-new-2",
        snapshot(shop, "gid://shopify/Order/scope-new-2", {
          shopifyTestOrder: true,
        }),
      ),
      "INV-000002",
    );

    await deleteOrder("gid://shopify/Order/scope-new-1");
    await deleteOrder("gid://shopify/Order/scope-new-2");

    const afterDelete = await evaluateInvoiceTestReset(shop);
    assert.equal(afterDelete.eligible, true);
    assert.equal(afterDelete.testScopeActive, true);

    const resetAgain = await resetVerifiedTestInvoiceNumbering(shop, {
      confirmed: true,
    });
    assert.equal(resetAgain.currentNextNumber, "INV-000001");
    assert.equal(resetAgain.lastAllocatedNumber, null);
    assert.equal(
      (
        await peekNextDocumentNumber(shop, "invoice", {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
        })
      ).documentNumber,
      "INV-000001",
    );

    // Permanent live high-water stays sealed.
    const hw = await prisma.$queryRaw<
      Array<{ lastAllocatedSequence: number; generation: number }>
    >`
      SELECT "lastAllocatedSequence", generation
      FROM "DocumentNumberHighWater"
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
      LIMIT 1
    `;
    assert.equal(hw[0]?.lastAllocatedSequence >= 2, true);
    assert.equal(hw[0]?.generation > 1, true);
  });
});

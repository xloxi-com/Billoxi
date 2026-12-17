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
    shopifyTestOrder: true,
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

describe("isolated postgres invoice test evidence recovery", { skip: !isolated }, () => {
  it("blocks reset when trusted snapshots show payment or refund history", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoiced,
      voidOrdersInvoice,
    } = await import("../app/order-invoice-status.server.ts");
    const { peekNextDocumentNumber } = await import(
      "../app/transaction-number.server.ts"
    );
    const {
      evaluateInvoiceTestReset,
      applyTrustedSnapshotEvidenceToReservations,
      resetVerifiedTestInvoiceNumbering,
      orderEvidenceFromShopifyOrder,
    } = await import("../app/invoice-test-number-reset.server.ts");
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );

    const shop = "evidence-protect.myshopify.com";
    const isolatedShop = "evidence-isolated.myshopify.com";
    await cleanup(prisma, [shop, isolatedShop]);

    const saveInvoice = async (
      target: string,
      updates: Record<string, unknown> = {},
    ) => {
      const current = await loadNumberSeriesForShop(target);
      await saveNumberSeriesForShop(target, {
        ...current,
        invoice: {
          ...current.invoice,
          prefix: "INV-",
          suffix: "",
          startingNumber: "000001",
          ...updates,
        },
      });
    };
    await saveInvoice(shop);
    await saveInvoice(isolatedShop);

    const deleteOrder = async (orderGid: string, target = shop) => {
      await voidOrdersInvoice(target, [orderGid]);
      await unmarkOrdersInvoiced(target, [orderGid], {
        confirmTestInvoice: true,
      });
    };

    assert.equal(
      orderEvidenceFromShopifyOrder({
        test: true,
        displayFinancialStatus: "REFUNDED",
        totalReceivedSet: { shopMoney: { amount: "12.10" } },
        totalRefundedSet: { shopMoney: { amount: "12.10" } },
      }).protectedFinancialHistory,
      true,
    );

    await markOrderInvoicedWithSnapshot(
      shop,
      "gid://shopify/Order/ev-1",
      snapshot(shop, "gid://shopify/Order/ev-1"),
    );
    await markOrderInvoicedWithSnapshot(
      shop,
      "gid://shopify/Order/ev-4",
      snapshot(shop, "gid://shopify/Order/ev-4"),
    );
    await deleteOrder("gid://shopify/Order/ev-1");
    await deleteOrder("gid://shopify/Order/ev-4");

    // Simulate historical null evidence columns after older issuances.
    await prisma.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET "shopifyTestOrder" = NULL, "protectedFinancialHistory" = NULL
      WHERE shop = ${shop} AND "documentType" = 'invoice'
    `;

    const unknown = await evaluateInvoiceTestReset(shop);
    assert.equal(unknown.eligible, false);
    assert.match(unknown.reason, /unknown historical test status/i);
    assert.equal(unknown.canOpenTestScope, true);
    assert.match(
      String(unknown.alternative),
      /test numbering scope|development store/i,
    );

    const updated = await applyTrustedSnapshotEvidenceToReservations(shop, {
      "INV-000001": snapshot(shop, "gid://shopify/Order/ev-1"),
      "INV-000002": snapshot(shop, "gid://shopify/Order/ev-4", {
        issuePaidAmount: "12.10",
        issueRefundedAmount: "12.10",
        issueFinancialStatus: "REFUNDED",
        shopifyTestOrder: true,
      }),
    });
    assert.equal(updated >= 1, true);

    const blocked = await evaluateInvoiceTestReset(shop);
    assert.equal(blocked.eligible, false);
    assert.match(blocked.reason, /protected payment or refund history/i);
    assert.notEqual(
      (
        await peekNextDocumentNumber(shop, "invoice", {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
        })
      ).documentNumber,
      "INV-000001",
    );

    await assert.rejects(
      () =>
        resetVerifiedTestInvoiceNumbering(shop, {
          confirmed: true,
        }),
      /protected payment or refund history/i,
    );

    // Isolated development shop with INV- starts at 000001 with no history.
    assert.equal(
      (
        await peekNextDocumentNumber(isolatedShop, "invoice", {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
        })
      ).documentNumber,
      "INV-000001",
    );
    const first = await markOrderInvoicedWithSnapshot(
      isolatedShop,
      "gid://shopify/Order/iso-1",
      snapshot(isolatedShop, "gid://shopify/Order/iso-1"),
    );
    const second = await markOrderInvoicedWithSnapshot(
      isolatedShop,
      "gid://shopify/Order/iso-2",
      snapshot(isolatedShop, "gid://shopify/Order/iso-2"),
    );
    const third = await markOrderInvoicedWithSnapshot(
      isolatedShop,
      "gid://shopify/Order/iso-3",
      snapshot(isolatedShop, "gid://shopify/Order/iso-3"),
    );
    assert.deepEqual([first, second, third], [
      "INV-000001",
      "INV-000002",
      "INV-000003",
    ]);
  });

  it("allows verified test reset when evidence is complete and unprotected", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoiced,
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

    const shop = "evidence-reset-ok.myshopify.com";
    await cleanup(prisma, [shop]);
    const current = await loadNumberSeriesForShop(shop);
    await saveNumberSeriesForShop(shop, {
      ...current,
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        entryMode: "auto",
      },
    });

    const deleteOrder = async (orderGid: string) => {
      await voidOrdersInvoice(shop, [orderGid]);
      await unmarkOrdersInvoiced(shop, [orderGid], {
        confirmTestInvoice: true,
      });
    };

    for (let index = 1; index <= 3; index += 1) {
      await markOrderInvoicedWithSnapshot(
        shop,
        `gid://shopify/Order/ok-${index}`,
        snapshot(shop, `gid://shopify/Order/ok-${index}`),
      );
    }
    await deleteOrder("gid://shopify/Order/ok-1");
    await deleteOrder("gid://shopify/Order/ok-2");
    await deleteOrder("gid://shopify/Order/ok-3");

    // Event-only historical number on a verified test order remains eligible.
    await prisma.$executeRaw`
      INSERT INTO "DocumentEventLog" (
        id, shop, action, "documentKind", "documentNumber", "orderGid", "createdAt"
      )
      VALUES (
        ${`evt-${shop}-extra`},
        ${shop},
        'downloaded',
        'invoice',
        'INV-000099',
        'gid://shopify/Order/ok-1',
        CURRENT_TIMESTAMP
      )
    `;

    const eligible = await evaluateInvoiceTestReset(shop);
    assert.equal(eligible.eligible, true);
    const reset = await resetVerifiedTestInvoiceNumbering(shop, {
      confirmed: true,
    });
    assert.equal(reset.eligible, true);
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
  });
});

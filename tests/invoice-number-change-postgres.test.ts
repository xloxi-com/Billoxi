import assert from "node:assert/strict";
import { describe, it } from "node:test";

const isolated =
  process.env.BILLOXI_ISOLATED_PG === "1" &&
  /127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL || "");

function snapshot(
  shop: string,
  orderGid: string,
  opts?: { shopifyTestOrder?: boolean; financialStatus?: string },
) {
  return {
    version: 1,
    shop,
    orderGid,
    total: "10.00",
    currencyCode: "EUR",
    lineItems: [],
    issuePaidAmount: "0.00",
    issueRefundedAmount: "0.00",
    issueFinancialStatus: opts?.financialStatus || "PENDING",
    shopifyTestOrder: opts?.shopifyTestOrder === true,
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
    await prisma.$executeRaw`DELETE FROM "OrderCreditNoteStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentEventLog" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${shop}`;
  }
}

describe("isolated postgres invoice number change", { skip: !isolated }, () => {
  it("blocks official issued renumber, allows verified test change, rejects duplicates", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      updateInvoiceDocumentDetails,
      voidOrdersInvoice,
    } = await import("../app/order-invoice-status.server.ts");
    const {
      evaluateInvoiceNumberChange,
      describeInvoiceDeleteUi,
      ISSUED_INVOICE_NUMBER_CHANGE_BLOCKED,
    } = await import("../app/invoice-lifecycle.server.ts");
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );

    const shop = "num-change-a.myshopify.com";
    const other = "num-change-b.myshopify.com";
    await cleanup(prisma, [shop, other]);

    const series = await loadNumberSeriesForShop(shop);
    await saveNumberSeriesForShop(shop, {
      ...series,
      invoice: {
        ...series.invoice,
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 1,
      },
    });

    const genuineNumber = await markOrderInvoicedWithSnapshot(
      shop,
      "gid://shopify/Order/nc-genuine-1",
      snapshot(shop, "gid://shopify/Order/nc-genuine-1", {
        shopifyTestOrder: false,
      }),
    );
    assert.equal(genuineNumber, "INV-000001");

    const genuineRow = (
      await prisma.$queryRaw<
        Array<{
          id: string;
          documentNumber: string | null;
          sequence: number | null;
          voidedAt: Date | null;
          lifecycleStatus: string | null;
          shop: string;
          orderGid: string;
          invoicedAt: Date;
          createdAt: Date;
          updatedAt: Date;
          customerNote: string | null;
          terms: string | null;
          archivedAt: Date | null;
          replacesInvoiceId: string | null;
          correctionReason: string | null;
        }>
      >`
        SELECT *
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "orderGid" = ${"gid://shopify/Order/nc-genuine-1"}
        LIMIT 1
      `
    )[0]!;

    const changeDecision = await evaluateInvoiceNumberChange(shop, genuineRow);
    assert.equal(changeDecision.allowed, false);
    assert.equal(changeDecision.reason, ISSUED_INVOICE_NUMBER_CHANGE_BLOCKED);

    const blocked = await updateInvoiceDocumentDetails(
      shop,
      "gid://shopify/Order/nc-genuine-1",
      {
        documentNumber: "INV-000010",
        invoicedAt: genuineRow.invoicedAt,
        customerNote: "",
        terms: "",
      },
    );
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.match(blocked.error, /cannot be renumbered/i);
    }

    const deleteUi = await describeInvoiceDeleteUi(shop, genuineRow);
    assert.equal(deleteUi.canDelete, false);
    assert.equal(deleteUi.needsTestConfirm, false);

    await voidOrdersInvoice(shop, ["gid://shopify/Order/nc-genuine-1"]);
    const voidedRow = (
      await prisma.$queryRaw<Array<typeof genuineRow>>`
        SELECT *
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "orderGid" = ${"gid://shopify/Order/nc-genuine-1"}
        LIMIT 1
      `
    )[0]!;
    const voidedChange = await evaluateInvoiceNumberChange(shop, voidedRow);
    assert.equal(voidedChange.allowed, true);

    const testNumber = await markOrderInvoicedWithSnapshot(
      shop,
      "gid://shopify/Order/nc-test-1",
      snapshot(shop, "gid://shopify/Order/nc-test-1", {
        shopifyTestOrder: true,
      }),
    );
    assert.ok(testNumber);

    const testRow = (
      await prisma.$queryRaw<Array<typeof genuineRow>>`
        SELECT *
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "orderGid" = ${"gid://shopify/Order/nc-test-1"}
        LIMIT 1
      `
    )[0]!;
    const testChange = await evaluateInvoiceNumberChange(shop, testRow);
    assert.equal(testChange.allowed, true);

    const renamed = await updateInvoiceDocumentDetails(
      shop,
      "gid://shopify/Order/nc-test-1",
      {
        documentNumber: "INV-000010",
        invoicedAt: testRow.invoicedAt,
        customerNote: "note",
        terms: "net 14",
      },
    );
    assert.equal(renamed.ok, true);

    const after = (
      await prisma.$queryRaw<
        Array<{ id: string; documentNumber: string | null; customerNote: string | null }>
      >`
        SELECT id, "documentNumber", "customerNote"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "orderGid" = ${"gid://shopify/Order/nc-test-1"}
        LIMIT 1
      `
    )[0]!;
    assert.equal(after.id, testRow.id);
    assert.equal(after.documentNumber, "INV-000010");
    assert.equal(after.customerNote, "note");

    const otherShopNumber = await markOrderInvoicedWithSnapshot(
      other,
      "gid://shopify/Order/nc-other-1",
      snapshot(other, "gid://shopify/Order/nc-other-1", {
        shopifyTestOrder: true,
      }),
    );
    assert.ok(otherShopNumber);

    // Same shop duplicate of the renamed number must fail.
    const dup = await updateInvoiceDocumentDetails(
      shop,
      "gid://shopify/Order/nc-genuine-1",
      {
        documentNumber: "INV-000010",
        invoicedAt: voidedRow.invoicedAt,
        customerNote: "",
        terms: "",
      },
    );
    assert.equal(dup.ok, false);

    await cleanup(prisma, [shop, other]);
  });
});

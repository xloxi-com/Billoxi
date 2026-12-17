import assert from "node:assert/strict";
import { describe, it } from "node:test";

const isolated =
  process.env.BILLOXI_ISOLATED_PG === "1" &&
  /127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL || "");

function snapshot(shop: string, orderGid: string) {
  return {
    version: 1,
    shop,
    orderGid,
    total: "10.00",
    currencyCode: "EUR",
    lineItems: [],
    issuePaidAmount: "0.00",
    issueRefundedAmount: "0.00",
    issueFinancialStatus: "PENDING",
    shopifyTestOrder: false,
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
    await prisma.$executeRaw`DELETE FROM "OrderInvoiceDraftStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderPackingSlipStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "OrderReturnStatus" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "SalesOrderDocumentNumber" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentEventLog" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${shop}`;
  }
}

describe("isolated postgres numbering policy", { skip: !isolated }, () => {
  it("supports sequential floor and custom unused-below-max allocation", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const { markOrderInvoicedWithSnapshot } = await import(
      "../app/order-invoice-status.server.ts"
    );
    const {
      peekNextDocumentNumber,
      validateSeriesSettingsAgainstFloor,
      assertManualDocumentNumberAvailable,
    } = await import("../app/transaction-number.server.ts");
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );
    const { resolveNumberSeriesNextSequence } = await import(
      "../app/number-series.ts"
    );
    const { markOrderDraft } = await import(
      "../app/order-invoice-draft-status.server.ts"
    );
    const { markOrderPackingSlip } = await import(
      "../app/order-packing-slip-status.server.ts"
    );

    const shop = "policy-a.myshopify.com";
    const other = "policy-b.myshopify.com";
    await cleanup(prisma, [shop, other]);

    const base = await loadNumberSeriesForShop(shop);
    await saveNumberSeriesForShop(shop, {
      ...base,
      invoice: {
        ...base.invoice,
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        numberingPolicy: "sequential",
        nextSequence: 1,
      },
    });

    for (let i = 1; i <= 5; i++) {
      const n = await markOrderInvoicedWithSnapshot(
        shop,
        `gid://shopify/Order/pol-seq-${i}`,
        snapshot(shop, `gid://shopify/Order/pol-seq-${i}`),
      );
      assert.equal(n, `INV-00000${i}`);
    }

    // Leave a genuine gap: release middle reservation evidence by deleting INV-000003 row
    // while keeping high-water at 5 (historical max). Simulate unused slot 6+ for sequential.
    await prisma.$executeRaw`
      DELETE FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
        AND "documentNumber" = ${"INV-000003"}
    `;
    await prisma.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET "lifecycleStatus" = 'released'
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "documentNumber" = ${"INV-000003"}
    `;

    // Sequential still refuses nextSequence below floor (except reclaimable tail).
    const sequentialReject = await validateSeriesSettingsAgainstFloor({
      shop,
      documentType: "invoice",
      entry: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        numberingPolicy: "sequential",
        nextSequence: 3,
      },
    });
    assert.match(String(sequentialReject), /protected historical|already used/i);

    // Custom allows unused 3 below historical max 5.
    const customOk = await validateSeriesSettingsAgainstFloor({
      shop,
      documentType: "invoice",
      entry: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        numberingPolicy: "custom",
        nextSequence: 3,
      },
    });
    assert.equal(customOk, null);

    const claimedReject = await validateSeriesSettingsAgainstFloor({
      shop,
      documentType: "invoice",
      entry: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        numberingPolicy: "custom",
        nextSequence: 1,
      },
    });
    assert.match(String(claimedReject), /already used/i);

    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        numberingPolicy: "custom",
        nextSequence: 3,
      },
    });

    const peek = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "INV-",
      startingNumber: "000001",
      suffix: "",
      numberingPolicy: "custom",
      nextSequence: 3,
    });
    assert.equal(peek.documentNumber, "INV-000003");
    assert.equal(
      resolveNumberSeriesNextSequence(
        {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
          numberingPolicy: "custom",
          nextSequence: 3,
        },
        5,
      ),
      3,
    );

    const issued = await markOrderInvoicedWithSnapshot(
      shop,
      "gid://shopify/Order/pol-custom-3",
      snapshot(shop, "gid://shopify/Order/pol-custom-3"),
    );
    assert.equal(issued, "INV-000003");

    const manualOk = await assertManualDocumentNumberAvailable({
      shop,
      documentType: "invoice",
      entry: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        numberingPolicy: "custom",
        nextSequence: 100,
      },
      documentNumber: "INV-000100",
    });
    assert.equal(manualOk, null);

    const manualDup = await assertManualDocumentNumberAvailable({
      shop,
      documentType: "invoice",
      entry: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        numberingPolicy: "custom",
      },
      documentNumber: "INV-000001",
    });
    assert.match(String(manualDup), /already used/i);

    // Other document types stay independent under custom.
    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      draft: {
        prefix: "DFT-",
        startingNumber: "0001",
        suffix: "",
        numberingPolicy: "custom",
        nextSequence: 50,
      },
      "packing-slip": {
        prefix: "PS-",
        startingNumber: "0001",
        suffix: "",
        numberingPolicy: "sequential",
        nextSequence: 1,
      },
    });
    const draftNumber = await markOrderDraft(
      shop,
      "gid://shopify/Order/pol-draft-1",
    );
    assert.equal(draftNumber, "DFT-0050");
    const packing = await markOrderPackingSlip(
      shop,
      "gid://shopify/Order/pol-pack-1",
    );
    assert.equal(packing, "PS-0001");

    // Tenant isolation: other shop unaffected.
    await saveNumberSeriesForShop(other, {
      ...(await loadNumberSeriesForShop(other)),
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        numberingPolicy: "sequential",
        nextSequence: 1,
      },
    });
    const otherFirst = await markOrderInvoicedWithSnapshot(
      other,
      "gid://shopify/Order/pol-other-1",
      snapshot(other, "gid://shopify/Order/pol-other-1"),
    );
    assert.equal(otherFirst, "INV-000001");

    // Concurrent custom issuance: shared nextSequence=200 under series lock.
    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        numberingPolicy: "custom",
        nextSequence: 200,
      },
    });
    const { withBoundedDatabaseRetry } = await import(
      "../app/db-retry.server.ts"
    );
    const results = await Promise.allSettled(
      Array.from({ length: 100 }, (_, i) =>
        withBoundedDatabaseRetry(() =>
          markOrderInvoicedWithSnapshot(
            shop,
            `gid://shopify/Order/pol-conc-${i}`,
            snapshot(shop, `gid://shopify/Order/pol-conc-${i}`),
          ),
        ),
      ),
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    assert.equal(fulfilled.length, 100);
    const numbers = new Set(
      fulfilled.map(
        (r) => (r as PromiseFulfilledResult<string>).value,
      ),
    );
    assert.equal(numbers.size, 100);
    assert.ok([...numbers].every((n) => /^INV-0002\d{2}$/.test(n)));

    await cleanup(prisma, [shop, other]);
  });
});

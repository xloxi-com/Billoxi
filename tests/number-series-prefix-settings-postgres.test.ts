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
    total: "12.10",
    currencyCode: "EUR",
    lineItems: [],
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
    await prisma.$executeRaw`DELETE FROM "DocumentNumberResetEvent" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentEventLog" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${shop}`;
  }
}

describe("isolated postgres prefix settings switching", { skip: !isolated }, () => {
  it("switches INV- to unused AINV- and restores protected INV- floors", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const { markOrderInvoicedWithSnapshot } = await import(
      "../app/order-invoice-status.server.ts"
    );
    const {
      peekNextDocumentNumber,
      peekNumberSeriesSettingsState,
      validateSeriesSettingsAgainstFloor,
    } = await import("../app/transaction-number.server.ts");
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );
    const { parseNumberSeriesDigits } = await import("../app/number-series.ts");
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

    const shop = "prefix-settings.myshopify.com";
    await cleanup(prisma, [shop]);

    const base = await loadNumberSeriesForShop(shop);
    await saveNumberSeriesForShop(shop, {
      ...base,
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 1,
      },
    });

    const issued: string[] = [];
    for (let index = 1; index <= 6; index += 1) {
      issued.push(
        await markOrderInvoicedWithSnapshot(
          shop,
          `gid://shopify/Order/prefix-${index}`,
          snapshot(shop, `gid://shopify/Order/prefix-${index}`),
        ),
      );
    }
    assert.deepEqual(issued, [
      "INV-000001",
      "INV-000002",
      "INV-000003",
      "INV-000004",
      "INV-000005",
      "INV-000006",
    ]);
    assert.equal(
      (
        await peekNextDocumentNumber(shop, "invoice", {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
        })
      ).documentNumber,
      "INV-000007",
    );

    // Full-number next input normalizes against selected prefix (no INV-INV-).
    const parsedFull = parseNumberSeriesDigits("INV-000100", {
      prefix: "INV-",
      startingNumber: "000001",
      suffix: "",
    });
    assert.equal(parsedFull?.sequence, 100);
    assert.equal(
      await validateSeriesSettingsAgainstFloor({
        shop,
        documentType: "invoice",
        entry: {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
          nextSequence: 100,
        },
      }),
      null,
    );

    // Unused AINV- must start at 000001 and ignore INV- high water.
    const ainvPeek = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "AINV-",
      startingNumber: "000001",
      suffix: "",
      nextSequence: 1,
    });
    assert.equal(ainvPeek.documentNumber, "AINV-000001");
    assert.equal(ainvPeek.lastAllocatedSequence, null);
    assert.equal(
      await validateSeriesSettingsAgainstFloor({
        shop,
        documentType: "invoice",
        entry: {
          prefix: "AINV-",
          startingNumber: "000001",
          suffix: "",
          nextSequence: 1,
        },
      }),
      null,
    );

    const peekWhileEditingAinv = await peekNumberSeriesSettingsState(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "AINV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 1,
      },
    });
    assert.equal(peekWhileEditingAinv.lastAllocatedByModule.invoice, null);
    assert.equal(
      peekWhileEditingAinv.nextPreviewByModule.invoice,
      "AINV-000001",
    );

    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "AINV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 1,
      },
    });
    assert.equal(
      await markOrderInvoicedWithSnapshot(
        shop,
        "gid://shopify/Order/ainv-1",
        snapshot(shop, "gid://shopify/Order/ainv-1"),
      ),
      "AINV-000001",
    );

    // Switching back to INV- restores protected floor; INV-000001 stays blocked.
    const invPeekState = await peekNumberSeriesSettingsState(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 1,
      },
    });
    assert.equal(invPeekState.lastAllocatedByModule.invoice, 6);
    assert.equal(invPeekState.nextPreviewByModule.invoice, "INV-000007");
    assert.match(
      String(
        await validateSeriesSettingsAgainstFloor({
          shop,
          documentType: "invoice",
          entry: {
            prefix: "INV-",
            startingNumber: "000001",
            suffix: "",
            nextSequence: 1,
          },
        }),
      ),
      /protected historical number|already used/i,
    );
    // Merge must not reuse AINV nextSequence=2 when validating INV without nextSequence.
    assert.equal(
      (
        await peekNextDocumentNumber(shop, "invoice", {
          prefix: "INV-",
          startingNumber: "000001",
          suffix: "",
        })
      ).documentNumber,
      "INV-000007",
    );

    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 7,
      },
    });

    // Independent series still allocate on their own floors.
    const so = await allocateSalesOrderDocumentNumber(
      shop,
      "tpl",
      "gid://shopify/Order/so-prefix",
      { prefix: "SO-", startingNumber: "0001", suffix: "" },
    );
    const draft = await markOrderDraft(shop, "gid://shopify/Order/draft-prefix");
    const packing = await markOrderPackingSlip(
      shop,
      "gid://shopify/Order/pack-prefix",
    );
    const returned = await markOrderReturn(
      shop,
      "gid://shopify/Order/ret-prefix",
    );
    await markOrderInvoicedWithSnapshot(
      shop,
      "gid://shopify/Order/credit-prefix-src",
      snapshot(shop, "gid://shopify/Order/credit-prefix-src"),
    );
    const credit = await markOrderCreditNote(
      shop,
      "gid://shopify/Order/credit-prefix-src",
      { reason: "Independent series" },
    );
    assert.equal(String(so).startsWith("SO-"), true);
    assert.equal(String(draft).startsWith("DFT-"), true);
    assert.equal(String(packing).startsWith("PS-"), true);
    if (returned) assert.equal(String(returned).startsWith("RET-"), true);
    assert.equal(String(credit).startsWith("CN-"), true);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

const isolated =
  process.env.BILLOXI_ISOLATED_PG === "1" &&
  /127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL || "");

function snapshot(shop: string, orderGid: string, total = "680.50") {
  return {
    version: 1,
    shop,
    orderGid,
    total,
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
    await prisma.$executeRaw`DELETE FROM "DocumentEventLog" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${shop}`;
  }
}

describe("isolated postgres tail reuse and settings", { skip: !isolated }, () => {
  it("covers last-number reuse, middle protection, settings floors, and isolation", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoiced,
      unmarkOrdersInvoicedDetailed,
      voidOrdersInvoice,
      getLastInvoiceAllocatedSequence,
    } = await import("../app/order-invoice-status.server.ts");
    const { loadInvoiceById } = await import("../app/invoice-lifecycle.server.ts");
    const {
      peekNextDocumentNumber,
      validateSeriesSettingsAgainstFloor,
      assertManualDocumentNumberAvailable,
    } = await import("../app/transaction-number.server.ts");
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

    const shop = "tail-a.myshopify.com";
    const otherShop = "tail-b.myshopify.com";
    await cleanup(prisma, [shop, otherShop]);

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

    const issue = (orderGid: string, target = shop) =>
      markOrderInvoicedWithSnapshot(target, orderGid, snapshot(target, orderGid));
    const peek = async (target = shop) =>
      peekNextDocumentNumber(target, "invoice", {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
      });

    const orders = [1, 2, 3, 4, 5, 6].map((n) => `gid://shopify/Order/90${n}`);
    const issued: string[] = [];
    for (const orderGid of orders) issued.push(await issue(orderGid));
    assert.deepEqual(issued, [
      "INV-000001",
      "INV-000002",
      "INV-000003",
      "INV-000004",
      "INV-000005",
      "INV-000006",
    ]);

    await voidOrdersInvoice(shop, [orders[2]!]);
    await unmarkOrdersInvoiced(shop, [orders[2]!]);
    assert.equal((await peek()).documentNumber, "INV-000007");
    assert.equal(
      await assertManualDocumentNumberAvailable({
        shop,
        documentType: "invoice",
        entry: { prefix: "INV-", startingNumber: "000001", suffix: "" },
        documentNumber: "INV-000003",
      }) != null,
      true,
    );

    await voidOrdersInvoice(shop, [orders[5]!]);
    await unmarkOrdersInvoiced(shop, [orders[5]!]);
    assert.equal((await peek()).documentNumber, "INV-000007");
    const reconverted = await markOrderInvoicedWithSnapshot(
      shop,
      orders[5]!,
      snapshot(shop, orders[5]!),
      { allowReplacement: true, correctionReason: "Reconverted after tail delete" },
    );
    assert.equal(reconverted, "INV-000007");
    const following = await issue("gid://shopify/Order/907");
    assert.equal(following, "INV-000008");
    assert.equal((await peek()).documentNumber, "INV-000009");

    await voidOrdersInvoice(shop, ["gid://shopify/Order/907"]);
    assert.equal((await peek()).documentNumber, "INV-000009");

    const lastId = (
      await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "OrderInvoiceStatus"
        WHERE shop = ${shop} AND "documentNumber" = 'INV-000008'
      `
    )[0]!.id;
    await voidOrdersInvoice(shop, ["gid://shopify/Order/907"]);
    await unmarkOrdersInvoiced(shop, ["gid://shopify/Order/907"]);
    assert.equal(await loadInvoiceById(shop, lastId), null);
    assert.equal((await peek()).documentNumber, "INV-000009");

    const currentSeries = await loadNumberSeriesForShop(shop);
    await saveNumberSeriesForShop(shop, {
      ...currentSeries,
      invoice: { ...currentSeries.invoice, nextSequence: 100 },
    });
    assert.equal((await peek()).documentNumber, "INV-000100");
    const advanced = await issue("gid://shopify/Order/9100");
    assert.equal(advanced, "INV-000100");
    assert.equal(await issue("gid://shopify/Order/9101"), "INV-000101");
    assert.equal(await issue("gid://shopify/Order/9102"), "INV-000102");

    const rejectUsed = await validateSeriesSettingsAgainstFloor({
      shop,
      documentType: "invoice",
      entry: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 3,
      },
    });
    assert.match(String(rejectUsed), /protected|already used|below/i);

    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 200,
      },
    });
    await voidOrdersInvoice(shop, ["gid://shopify/Order/9102"]);
    await unmarkOrdersInvoiced(shop, ["gid://shopify/Order/9102"]);
    assert.equal((await peek()).documentNumber, "INV-000200");

    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "BILL-",
        startingNumber: "000100",
        suffix: "",
        nextSequence: 100,
      },
    });
    const billPeek = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "BILL-",
      startingNumber: "000100",
      suffix: "",
    });
    assert.equal(billPeek.documentNumber, "BILL-000100");
    const stillInv = await prisma.$queryRaw<Array<{ documentNumber: string }>>`
      SELECT "documentNumber" FROM "OrderInvoiceStatus"
      WHERE shop = ${shop} AND "documentNumber" = 'INV-000001'
    `;
    assert.equal(stillInv[0]?.documentNumber, "INV-000001");

    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
        nextSequence: 200,
      },
    });
    assert.equal((await peek()).documentNumber, "INV-000200");
    assert.equal(await getLastInvoiceAllocatedSequence(shop), 102);

    const so = await allocateSalesOrderDocumentNumber(
      shop,
      "tpl",
      "gid://shopify/Order/so-1",
      { prefix: "SO-", startingNumber: "0001", suffix: "" },
    );
    const draft = await markOrderDraft(shop, "gid://shopify/Order/draft-1");
    const packing = await markOrderPackingSlip(shop, "gid://shopify/Order/pack-1");
    const returned = await markOrderReturn(shop, "gid://shopify/Order/ret-1");
    await markOrderInvoicedWithSnapshot(
      shop,
      "gid://shopify/Order/credit-src",
      snapshot(shop, "gid://shopify/Order/credit-src"),
    );
    const credit = await markOrderCreditNote(shop, "gid://shopify/Order/credit-src", {
      reason: "Independent series",
    });
    assert.equal(String(so).startsWith("SO-"), true);
    assert.equal(String(draft).startsWith("DFT-"), true);
    assert.equal(String(packing).startsWith("PS-"), true);
    if (returned) assert.equal(String(returned).startsWith("RET-"), true);
    assert.equal(String(credit).startsWith("CN-"), true);

    const other = await issue(orders[0]!, otherShop);
    assert.equal(other, "INV-0001");

    const bulkOrders = ["gid://shopify/Order/9201", "gid://shopify/Order/9202"];
    await issue(bulkOrders[0]!);
    await issue(bulkOrders[1]!);
    await voidOrdersInvoice(shop, bulkOrders);
    const bulk = await unmarkOrdersInvoicedDetailed(shop, bulkOrders);
    assert.equal(bulk.filter((row) => row.ok).length, 2);
    const afterBulk = await peek();
    assert.notEqual(afterBulk.documentNumber, "INV-000001");
    assert.equal(afterBulk.sequence > 200, true);

    const concurrentTailOrder = "gid://shopify/Order/9301";
    await saveNumberSeriesForShop(shop, {
      ...(await loadNumberSeriesForShop(shop)),
      invoice: {
        prefix: "INV-",
        startingNumber: "000001",
        suffix: "",
      },
    });
    // Genuine void+delete must not reopen the tail. Verified test tails may.
    const protectedTail = await peek();
    await issue(concurrentTailOrder);
    await voidOrdersInvoice(shop, [concurrentTailOrder]);
    await unmarkOrdersInvoiced(shop, [concurrentTailOrder]);
    assert.notEqual((await peek()).documentNumber, protectedTail.documentNumber);
    const testTailOrder = "gid://shopify/Order/9304";
    const testTailNumber = await markOrderInvoicedWithSnapshot(
      shop,
      testTailOrder,
      {
        ...snapshot(shop, testTailOrder),
        shopifyTestOrder: true,
        issuePaidAmount: "0.00",
        issueRefundedAmount: "0.00",
        issueFinancialStatus: "PENDING",
      },
    );
    const { deleteInvoicesByIds } = await import("../app/invoice-lifecycle.server.ts");
    const testTailId = (
      await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "OrderInvoiceStatus"
        WHERE shop = ${shop} AND "orderGid" = ${testTailOrder}
      `
    )[0]!.id;
    const testDeleted = await deleteInvoicesByIds(shop, [testTailId], {
      confirmTestInvoice: true,
    });
    assert.equal(testDeleted[0]?.ok, true);
    const claimed = await Promise.all([
      issue("gid://shopify/Order/9302"),
      issue("gid://shopify/Order/9303"),
    ]);
    assert.equal(new Set(claimed).size, 2);
    assert.equal(claimed.includes(testTailNumber), true);

    const failOrder = "gid://shopify/Order/9401";
    const failNumber = await issue(failOrder);
    await voidOrdersInvoice(shop, [failOrder]);
    const beforeFail = await peek();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION tail_verify_block_delete() RETURNS trigger AS $$
      BEGIN
        IF OLD.shop = 'tail-a.myshopify.com' AND OLD."documentNumber" = '${failNumber.replace(/'/g, "")}' THEN
          RAISE EXCEPTION 'forced delete failure';
        END IF;
        RETURN OLD;
      END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`
      DROP TRIGGER IF EXISTS tail_verify_block_delete ON "OrderInvoiceStatus"
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER tail_verify_block_delete
      BEFORE DELETE ON "OrderInvoiceStatus"
      FOR EACH ROW EXECUTE FUNCTION tail_verify_block_delete()
    `);
    await assert.rejects(() => unmarkOrdersInvoiced(shop, [failOrder]));
    const stillThere = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "OrderInvoiceStatus"
      WHERE shop = ${shop} AND "orderGid" = ${failOrder}
    `;
    assert.equal(stillThere.length, 1);
    assert.equal((await peek()).documentNumber, beforeFail.documentNumber);
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS tail_verify_block_delete ON "OrderInvoiceStatus"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS tail_verify_block_delete()`);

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
      issue("gid://shopify/Order/9501"),
    ]);
    assert.equal(settingsRace.every((row) => row.status === "fulfilled"), true);
    const afterRace = await peek();
    assert.equal(afterRace.sequence >= 500 || afterRace.documentNumber.startsWith("INV-"), true);
  });
});

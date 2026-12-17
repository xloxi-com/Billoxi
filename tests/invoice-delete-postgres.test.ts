import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applyInvoiceFinancialSnapshot } from "../app/invoice-financial-snapshot.ts";
import { defaultTemplateSettings } from "../app/sales-order-document.ts";
import { emptyStoreDetails } from "../app/store-details.ts";

const isolated =
  process.env.BILLOXI_ISOLATED_PG === "1" &&
  /127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL || "");

function snapshot(shop: string, orderGid: string, total = "680.50") {
  return {
    version: 1,
    shop,
    orderGid,
    salesOrderName: "#1001",
    capturedAt: new Date().toISOString(),
    currencyCode: "EUR",
    billing: {
      company: "",
      companyId: "",
      name: "Fixture",
      address: [],
      phone: "",
      email: "",
      taxId: "",
      vatNumber: "",
    },
    shipping: {
      company: "",
      companyId: "",
      name: "Fixture",
      address: [],
      phone: "",
      email: "",
      taxId: "",
      vatNumber: "",
    },
    customer: {
      company: "",
      companyId: "",
      name: "Fixture",
      address: [],
      phone: "",
      email: "",
      taxId: "",
      vatNumber: "",
    },
    customerName: "Fixture",
    email: null,
    phone: null,
    lineItems: [],
    subtotal: total,
    discount: "0.00",
    shippingPrice: "0.00",
    tax: "0.00",
    total,
    taxSummary: [],
    issuePaidAmount: "0.00",
    issueBalanceDue: total,
    issueRefundedAmount: "0.00",
    issueFinancialStatus: "PENDING",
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
    await prisma.$executeRaw`DELETE FROM "DocumentNumberReservation" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "DocumentNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "InvoiceNumberHighWater" WHERE shop = ${shop}`;
    await prisma.$executeRaw`DELETE FROM "ShopSettings" WHERE shop = ${shop}`;
  }
}

describe("isolated postgres invoice deletion lifecycle", { skip: !isolated }, () => {
  it("deletes eligible invoices, protects issued documents, and preserves numbering", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoiced,
      unmarkOrdersInvoicedDetailed,
      voidOrdersInvoice,
      getAllInvoicedMeta,
    } = await import("../app/order-invoice-status.server.ts");
    const {
      deleteInvoicesByIds,
      orderHasDeletedInvoiceHistory,
    } = await import("../app/invoice-lifecycle.server.ts");
    const { markOrderCreditNote } = await import(
      "../app/order-credit-note-status.server.ts"
    );
    const { peekNextDocumentNumber } = await import(
      "../app/transaction-number.server.ts"
    );
    const { loadInvoiceFinancialSnapshots } = await import(
      "../app/invoice-snapshot.server.ts"
    );
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "../app/shop-settings.server.ts"
    );

    const shop = "delete-a.myshopify.com";
    const otherShop = "delete-b.myshopify.com";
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

    const orders = [1, 2, 3, 4].map((n) => `gid://shopify/Order/80${n}`);
    const issued: string[] = [];
    for (const orderGid of orders) {
      issued.push(
        await markOrderInvoicedWithSnapshot(shop, orderGid, snapshot(shop, orderGid)),
      );
    }
    assert.deepEqual(issued, [
      "INV-000001",
      "INV-000002",
      "INV-000003",
      "INV-000004",
    ]);

    await prisma.$executeRaw`
      UPDATE "OrderInvoiceStatus"
      SET "archivedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop} AND "documentNumber" = 'INV-000001'
    `;
    const visible = await getAllInvoicedMeta(shop);
    assert.equal(visible.has(orders[0]!), true);
    const archivedSnapshots = await loadInvoiceFinancialSnapshots(shop, [orders[0]!]);
    assert.equal(archivedSnapshots.get(orders[0]!)?.total, "680.50");

    await assert.rejects(
      () => unmarkOrdersInvoiced(shop, [orders[3]!]),
      /Issued invoices cannot be permanently deleted/,
    );
    const issuedStillThere = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "OrderInvoiceStatus"
      WHERE shop = ${shop} AND "documentNumber" = 'INV-000004'
    `;
    assert.equal(issuedStillThere.length, 1);

    await voidOrdersInvoice(shop, [orders[3]!]);
    const single = await unmarkOrdersInvoiced(shop, [orders[3]!]);
    assert.equal(single, 1);
    const afterSingle = await prisma.$queryRaw<Array<{ documentNumber: string }>>`
      SELECT "documentNumber" FROM "OrderInvoiceStatus"
      WHERE shop = ${shop} AND "orderGid" = ${orders[3]!}
    `;
    assert.equal(afterSingle.length, 0);
    const reservation = await prisma.$queryRaw<
      Array<{ documentNumber: string; lifecycleStatus: string; sequence: number }>
    >`
      SELECT "documentNumber", "lifecycleStatus", sequence
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop} AND "documentNumber" = 'INV-000004'
    `;
    assert.equal(reservation[0]?.lifecycleStatus, "deleted");
    assert.equal(reservation[0]?.sequence, 4);
    const highWater = await prisma.$queryRaw<Array<{ lastAllocatedSequence: number }>>`
      SELECT "lastAllocatedSequence" FROM "DocumentNumberHighWater"
      WHERE shop = ${shop} AND "documentType" = 'invoice'
    `;
    assert.equal(highWater[0]?.lastAllocatedSequence, 4);
    const nextAfterOne = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "INV-",
      startingNumber: "000001",
      suffix: "",
    });
    assert.equal(nextAfterOne.documentNumber, "INV-000005");

    await voidOrdersInvoice(shop, [orders[1]!, orders[2]!]);
    const bulk = await unmarkOrdersInvoicedDetailed(shop, [orders[1]!, orders[2]!]);
    assert.equal(bulk.filter((row) => row.ok).length, 2);

    const creditedOrder = orders[0]!;
    const creditedId = (
      await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "OrderInvoiceStatus"
        WHERE shop = ${shop} AND "orderGid" = ${creditedOrder}
      `
    )[0]!.id;
    await markOrderCreditNote(shop, creditedOrder, {
      invoiceId: creditedId,
      reason: "Dependency credit",
    });
    const blockedByCredit = await unmarkOrdersInvoicedDetailed(shop, [creditedOrder]);
    assert.equal(blockedByCredit[0]?.ok, false);
    assert.match(String(blockedByCredit[0]?.error), /credit note/i);
    const creditStillThere = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "OrderCreditNoteStatus"
      WHERE shop = ${shop} AND "invoiceId" = ${creditedId}
    `;
    assert.equal(creditStillThere.length > 0, true);

    const otherIssued = await markOrderInvoicedWithSnapshot(
      otherShop,
      orders[0]!,
      snapshot(otherShop, orders[0]!),
    );
    assert.equal(otherIssued.startsWith("INV-"), true);
    assert.notEqual(otherIssued, issued[0]);
    const crossTenant = await deleteInvoicesByIds(otherShop, [creditedId], {
      confirmTestInvoice: true,
    });
    assert.equal(crossTenant[0]?.ok, false);
    const shopAStillHasCreditInvoice = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "OrderInvoiceStatus" WHERE shop = ${shop} AND id = ${creditedId}
    `;
    assert.equal(shopAStillHasCreditInvoice.length, 1);

    await prisma.$executeRaw`
      DELETE FROM "OrderCreditNoteStatus" WHERE shop = ${shop} AND "invoiceId" = ${creditedId}
    `;
    const spoofedTestDelete = await deleteInvoicesByIds(shop, [creditedId], {
      confirmTestInvoice: true,
    });
    assert.equal(spoofedTestDelete[0]?.ok, false);
    const genuineDelete = await deleteInvoicesByIds(shop, [creditedId]);
    assert.equal(genuineDelete[0]?.ok, false);
    const remaining = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM "OrderInvoiceStatus" WHERE shop = ${shop}
    `;
    assert.equal(remaining[0]?.count, 1);
    const nextAfterAll = await peekNextDocumentNumber(shop, "invoice", {
      prefix: "INV-",
      startingNumber: "000001",
      suffix: "",
    });
    assert.equal(nextAfterAll.documentNumber, "INV-000005");

    assert.equal(await orderHasDeletedInvoiceHistory(shop, orders[3]!), true);
    await assert.rejects(() =>
      markOrderInvoicedWithSnapshot(shop, orders[3]!, snapshot(shop, orders[3]!)),
    );
    const reconverted = await markOrderInvoicedWithSnapshot(
      shop,
      orders[3]!,
      snapshot(shop, orders[3]!, "680.50"),
      { allowReplacement: true, correctionReason: "Reconverted after delete" },
    );
    assert.equal(reconverted, "INV-000005");
    const reconvertedRow = await prisma.$queryRaw<
      Array<{ documentNumber: string; total: string | null }>
    >`
      SELECT "documentNumber", "financialSnapshot" ->> 'total' AS total
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop} AND "orderGid" = ${orders[3]!}
    `;
    assert.equal(reconvertedRow.length, 1);
    assert.equal(reconvertedRow[0]?.total, "680.50");

    const duplicateWebhook = await markOrderInvoicedWithSnapshot(
      shop,
      orders[3]!,
      snapshot(shop, orders[3]!),
    );
    assert.equal(duplicateWebhook, "INV-000005");

    const raceOrder = "gid://shopify/Order/8099";
    const raceInvoice = await markOrderInvoicedWithSnapshot(
      shop,
      raceOrder,
      snapshot(shop, raceOrder),
    );
    await voidOrdersInvoice(shop, [raceOrder]);
    const race = await Promise.allSettled([
      unmarkOrdersInvoiced(shop, [raceOrder]),
      markOrderInvoicedWithSnapshot(shop, raceOrder, snapshot(shop, raceOrder), {
        allowReplacement: true,
        correctionReason: "Concurrent conversion",
      }),
    ]);
    assert.equal(race.some((row) => row.status === "fulfilled"), true);
    const raceRows = await prisma.$queryRaw<
      Array<{ documentNumber: string; voidedAt: Date | null; lifecycleStatus: string | null }>
    >`
      SELECT "documentNumber", "voidedAt", "lifecycleStatus"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop} AND "orderGid" = ${raceOrder}
    `;
    const activeRace = raceRows.filter(
      (row) => !row.voidedAt && (row.lifecycleStatus || "issued") === "issued",
    );
    assert.equal(activeRace.length <= 1, true);
    assert.equal(raceInvoice.startsWith("INV-"), true);

    const liveMismatch = {
      id: orders[3]!,
      name: "#1001",
      documentNumber: reconverted,
      total: "744.50",
      subtotal: "744.50",
      balanceDue: "680.50",
      paidAmount: "0.00",
      refundedAmount: "0.00",
      currencyCode: "EUR",
      lineItems: [],
      billing: snapshot(shop, orders[3]!).billing,
      shipping: snapshot(shop, orders[3]!).shipping,
      customer: snapshot(shop, orders[3]!).customer,
      customerName: "Fixture",
      email: null,
      phone: null,
      taxSummary: [],
      discount: "0.00",
      shippingPrice: "0.00",
      tax: "0.00",
      financialStatus: "PENDING",
      settings: defaultTemplateSettings,
      store: emptyStoreDetails,
    };
    const stored = (
      await loadInvoiceFinancialSnapshots(shop, [orders[3]!])
    ).get(orders[3]!);
    assert.equal(stored?.total, "680.50");
    const rendered = applyInvoiceFinancialSnapshot(
      liveMismatch as never,
      stored!,
    );
    assert.equal(rendered.total, "680.50");
    assert.equal(rendered.balanceDue, "680.50");
  });

  it("rejects mixed bulk deletion, already-deleted invoices, and last-invoice cleanup", async () => {
    const prisma = (await import("../app/db.server.ts")).default;
    const {
      markOrderInvoicedWithSnapshot,
      unmarkOrdersInvoicedDetailed,
      voidOrdersInvoice,
    } = await import("../app/order-invoice-status.server.ts");
    const { deleteInvoicesByIds, loadInvoiceById } = await import(
      "../app/invoice-lifecycle.server.ts"
    );

    const shop = "delete-mixed.myshopify.com";
    const otherShop = "delete-mixed-b.myshopify.com";
    await cleanup(prisma, [shop, otherShop]);

    const eligibleOrder = "gid://shopify/Order/9101";
    const issuedOrder = "gid://shopify/Order/9102";
    await markOrderInvoicedWithSnapshot(shop, eligibleOrder, snapshot(shop, eligibleOrder));
    await markOrderInvoicedWithSnapshot(shop, issuedOrder, snapshot(shop, issuedOrder));
    await voidOrdersInvoice(shop, [eligibleOrder]);

    const eligibleId = (
      await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "OrderInvoiceStatus"
        WHERE shop = ${shop} AND "orderGid" = ${eligibleOrder}
      `
    )[0]!.id;
    const issuedId = (
      await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "OrderInvoiceStatus"
        WHERE shop = ${shop} AND "orderGid" = ${issuedOrder}
      `
    )[0]!.id;

    const mixed = await deleteInvoicesByIds(shop, [eligibleId, issuedId], {
      bulk: true,
    });
    assert.equal(mixed.every((row) => row.ok === false), true);
    assert.match(
      mixed.map((row) => row.error).join(" "),
      /INV-|not eligible|cannot be permanently deleted/i,
    );
    assert.equal((await loadInvoiceById(shop, eligibleId))?.id, eligibleId);
    assert.equal((await loadInvoiceById(shop, issuedId))?.id, issuedId);

    const firstDelete = await deleteInvoicesByIds(shop, [eligibleId]);
    assert.equal(firstDelete[0]?.ok, true);
    const repeat = await deleteInvoicesByIds(shop, [eligibleId]);
    assert.equal(repeat[0]?.ok, false);
    assert.match(String(repeat[0]?.error), /not found/i);

    const staleBulk = await unmarkOrdersInvoicedDetailed(shop, [
      eligibleOrder,
      issuedOrder,
    ]);
    assert.equal(staleBulk.every((row) => row.ok === false), true);
    assert.equal((await loadInvoiceById(shop, issuedId))?.id, issuedId);

    await voidOrdersInvoice(shop, [issuedOrder]);
    const lastDelete = await unmarkOrdersInvoicedDetailed(shop, [issuedOrder]);
    assert.equal(lastDelete[0]?.ok, true);
    const remaining = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM "OrderInvoiceStatus" WHERE shop = ${shop}
    `;
    assert.equal(remaining[0]?.count, 0);
    const reserved = await prisma.$queryRaw<
      Array<{ documentNumber: string; lifecycleStatus: string }>
    >`
      SELECT "documentNumber", "lifecycleStatus"
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop} AND "documentType" = 'invoice'
      ORDER BY sequence
    `;
    assert.equal(reserved.length, 2);
    assert.equal(reserved.every((row) => row.lifecycleStatus === "deleted"), true);

    const otherId = (
      await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "OrderInvoiceStatus" WHERE shop = ${otherShop}
      `
    )[0]?.id;
    assert.equal(otherId, undefined);
    const cross = await deleteInvoicesByIds(otherShop, [issuedId]);
    assert.equal(cross[0]?.ok, false);
  });
});

import { PrismaClient } from "@prisma/client";

process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  "postgresql://postgres@127.0.0.1:55432/billoxi_shopravi_init_verify";
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.BILLOXI_ISOLATED_PG = "1";

const shop = "shopravi-nl.myshopify.com";

function snapshot(orderGid) {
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

const { peekNextDocumentNumber } = await import(
  "../app/transaction-number.server.ts"
);
const { markOrderInvoicedWithSnapshot } = await import(
  "../app/order-invoice-status.server.ts"
);
const { loadNumberSeriesForShop } = await import("../app/shop-settings.server.ts");
const prisma = (await import("../app/db.server.ts")).default;

const series = (await loadNumberSeriesForShop(shop)).invoice;
const before = await peekNextDocumentNumber(shop, "invoice", series);
const n1 = await markOrderInvoicedWithSnapshot(
  shop,
  "gid://shopify/Order/init-verify-1",
  snapshot("gid://shopify/Order/init-verify-1"),
);
const n2 = await markOrderInvoicedWithSnapshot(
  shop,
  "gid://shopify/Order/init-verify-2",
  snapshot("gid://shopify/Order/init-verify-2"),
);
const n3 = await markOrderInvoicedWithSnapshot(
  shop,
  "gid://shopify/Order/init-verify-3",
  snapshot("gid://shopify/Order/init-verify-3"),
);

// Duplicate protection: same order again should not mint a new number.
const again = await markOrderInvoicedWithSnapshot(
  shop,
  "gid://shopify/Order/init-verify-1",
  snapshot("gid://shopify/Order/init-verify-1"),
);

const afterPeek = await peekNextDocumentNumber(
  shop,
  "invoice",
  (await loadNumberSeriesForShop(shop)).invoice,
);

const concurrent = await Promise.allSettled([
  markOrderInvoicedWithSnapshot(
    shop,
    "gid://shopify/Order/init-verify-c1",
    snapshot("gid://shopify/Order/init-verify-c1"),
  ),
  markOrderInvoicedWithSnapshot(
    shop,
    "gid://shopify/Order/init-verify-c2",
    snapshot("gid://shopify/Order/init-verify-c2"),
  ),
]);

const concurrentNumbers = concurrent
  .filter((r) => r.status === "fulfilled")
  .map((r) => r.value)
  .sort();

const hw = await prisma.$queryRaw`
  SELECT "documentType", "seriesKey", "lastAllocatedSequence", generation,
         "activeLastAllocatedSequence"
  FROM "DocumentNumberHighWater"
  WHERE shop = ${shop}
  ORDER BY "documentType", "seriesKey"
`;

const oldLinks = await prisma.$queryRaw`
  SELECT id, "documentNumber"
  FROM "OrderInvoiceStatus"
  WHERE shop = ${shop}
    AND id IN (
      '5b2c75c1-17a3-41b5-92c8-7e3f654e363c',
      'cf247bb7-ab49-4af6-a5a5-d70bc8e6edd4',
      '299e950a-a719-4b7e-9085-903d193223df',
      '1ce03028-7337-4c23-95ae-0cd68c22afca'
    )
`;

const newRows = await prisma.$queryRaw`
  SELECT id, "documentNumber", "orderGid"
  FROM "OrderInvoiceStatus"
  WHERE shop = ${shop}
  ORDER BY "documentNumber"
`;

const reservationsStillThere = await prisma.$queryRaw`
  SELECT COUNT(*)::int AS n
  FROM "DocumentNumberReservation"
  WHERE shop = ${shop}
    AND "documentType" = 'invoice'
    AND "lifecycleStatus" = 'deleted'
`;

console.log(
  JSON.stringify(
    {
      beforePreview: before.documentNumber,
      allocated: [n1, n2, n3],
      duplicateSameOrder: again,
      afterPreview: afterPeek.documentNumber,
      concurrent: {
        settled: concurrent.map((r) => r.status),
        numbers: concurrentNumbers,
        unique: new Set(concurrentNumbers).size === concurrentNumbers.length,
      },
      highWater: hw,
      oldInvoiceIdsStillAbsent: oldLinks.length === 0,
      newInvoices: newRows,
      deletedReservationsPreserved: reservationsStillThere[0]?.n ?? 0,
      pass:
        before.documentNumber === "INV-000001" &&
        n1 === "INV-000001" &&
        n2 === "INV-000002" &&
        n3 === "INV-000003" &&
        again === "INV-000001" &&
        concurrentNumbers.length === 2 &&
        new Set(concurrentNumbers).size === 2 &&
        oldLinks.length === 0 &&
        (reservationsStillThere[0]?.n ?? 0) >= 4,
    },
    null,
    2,
  ),
);

await prisma.$disconnect();
process.exit(
  before.documentNumber === "INV-000001" &&
    n1 === "INV-000001" &&
    n2 === "INV-000002" &&
    n3 === "INV-000003" &&
    again === "INV-000001" &&
    concurrentNumbers.length === 2 &&
    new Set(concurrentNumbers).size === 2 &&
    oldLinks.length === 0
    ? 0
    : 1,
);

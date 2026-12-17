import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

function parseEnv(path) {
  const text = readFileSync(path, "utf8");
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    values[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, "");
  }
  return values;
}

const SHOP = "shopravi-nl.myshopify.com";
const mode = process.argv[2] || "isolated";
const url =
  mode === "prod"
    ? parseEnv("d:/Code Project/shopify apps/invoice/.env").DIRECT_URL ||
      parseEnv("d:/Code Project/shopify apps/invoice/.env").DATABASE_URL
    : "postgresql://postgres@127.0.0.1:55432/billoxi_shopravi_init_verify";

const prisma = new PrismaClient({ datasources: { db: { url } } });

const reservations = await prisma.$queryRaw`
  SELECT *
  FROM "DocumentNumberReservation"
  WHERE shop = ${SHOP} AND "documentType" = 'invoice'
  ORDER BY sequence NULLS LAST, "allocatedAt"
`;

const events = await prisma.$queryRaw`
  SELECT "createdAt", action, "documentNumber", "orderGid", "documentKind"
  FROM "DocumentEventLog"
  WHERE shop = ${SHOP}
  ORDER BY "createdAt"
`;

const hwAll = await prisma.$queryRaw`
  SELECT * FROM "DocumentNumberHighWater" WHERE shop = ${SHOP} ORDER BY "documentType"
`;

const invHw = await prisma.$queryRaw`
  SELECT * FROM "InvoiceNumberHighWater" WHERE shop = ${SHOP}
`;

const settings = await prisma.$queryRaw`
  SELECT "numberSeries", "invoiceSettings", "updatedAt"
  FROM "ShopSettings" WHERE shop = ${SHOP} LIMIT 1
`;

const invoices = await prisma.$queryRaw`
  SELECT COUNT(*)::int AS n FROM "OrderInvoiceStatus" WHERE shop = ${SHOP}
`;

const drafts = await prisma.$queryRaw`
  SELECT "orderGid", "documentNumber", "draftedAt"
  FROM "OrderInvoiceDraftStatus" WHERE shop = ${SHOP}
`;

const so = await prisma.$queryRaw`
  SELECT "orderGid", "documentNumber"
  FROM "SalesOrderDocumentNumber" WHERE shop = ${SHOP}
  ORDER BY "documentNumber"
  LIMIT 20
`;

const resetEv = await prisma.$queryRaw`
  SELECT * FROM "DocumentNumberResetEvent" WHERE shop = ${SHOP}
`.catch(() => []);

console.log(
  JSON.stringify(
    {
      mode,
      invoices: invoices[0],
      invoiceHw: invHw,
      documentHw: hwAll,
      resetEvents: resetEv,
      reservations,
      drafts,
      salesOrderSample: so,
      numberSeries: settings[0]?.numberSeries ?? null,
      invoiceSettings: settings[0]?.invoiceSettings ?? null,
      events,
      orderGids: [
        ...new Set(
          reservations
            .map((r) => r.orderGid)
            .filter(Boolean)
            .concat(events.map((e) => e.orderGid).filter(Boolean)),
        ),
      ],
    },
    null,
    2,
  ),
);

await prisma.$disconnect();

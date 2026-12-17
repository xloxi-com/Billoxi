import { spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

const PG = "C:\\Program Files\\PostgreSQL\\17\\bin";
const admin = "postgresql://postgres@127.0.0.1:55432/postgres";
const db = "billoxi_shopravi_hist_verify";
const dump =
  "C:\\Users\\Alone Hero\\AppData\\Local\\billoxi-prod-backups\\billoxi-prod-2026-12-17T17-14-11-539Z.dump";
const url = `postgresql://postgres@127.0.0.1:55432/${db}`;
const shop = "shopravi-nl.myshopify.com";

spawnSync(
  `${PG}\\psql.exe`,
  [
    admin,
    "-c",
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${db}' AND pid <> pg_backend_pid();`,
  ],
  { encoding: "utf8" },
);
spawnSync(
  `${PG}\\psql.exe`,
  [admin, "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE IF EXISTS ${db};`],
  { encoding: "utf8" },
);
spawnSync(
  `${PG}\\psql.exe`,
  [admin, "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE ${db};`],
  { encoding: "utf8" },
);
const restore = spawnSync(
  `${PG}\\pg_restore.exe`,
  [`--dbname=${url}`, "--no-owner", "--no-acl", dump],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
console.log(
  JSON.stringify({
    restoreStatus: restore.status,
    vaultNoise: /supabase_vault/i.test(restore.stderr || ""),
  }),
);

const prisma = new PrismaClient({ datasources: { db: { url } } });
const inv = await prisma.$queryRaw`
  SELECT id, "documentNumber", "orderGid", "lifecycleStatus", "voidedAt",
    ("financialSnapshot"->>'shopifyTestOrder') AS test,
    ("financialSnapshot"->>'issueFinancialStatus') AS fin,
    ("financialSnapshot"->>'issuePaidAmount') AS paid,
    ("financialSnapshot"->>'issueRefundedAmount') AS refunded,
    ("financialSnapshot"->>'total') AS total,
    ("financialSnapshot"->>'orderName') AS order_name,
    "invoicedAt", "createdAt"
  FROM "OrderInvoiceStatus"
  WHERE shop = ${shop}
  ORDER BY "documentNumber"
`;
const res = await prisma.$queryRaw`
  SELECT "documentNumber", "lifecycleStatus", "orderGid",
    "shopifyTestOrder", "protectedFinancialHistory"
  FROM "DocumentNumberReservation"
  WHERE shop = ${shop} AND "documentType" = 'invoice'
  ORDER BY sequence
`.catch(async () =>
  prisma.$queryRaw`
    SELECT "documentNumber", "lifecycleStatus", "orderGid"
    FROM "DocumentNumberReservation"
    WHERE shop = ${shop} AND "documentType" = 'invoice'
    ORDER BY sequence
  `,
);

console.log(JSON.stringify({ invoices: inv, reservations: res }, null, 2));
await prisma.$disconnect();

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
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
const PG = "C:\\Program Files\\PostgreSQL\\17\\bin";
const backupDir = join(
  process.env.LOCALAPPDATA || "",
  "billoxi-prod-backups",
);
mkdirSync(backupDir, { recursive: true });

const env = parseEnv("d:/Code Project/shopify apps/invoice/.env");
const prodUrl = env.DIRECT_URL || env.DATABASE_URL;
if (!prodUrl) {
  console.error("Missing DIRECT_URL/DATABASE_URL");
  process.exit(1);
}
const prodHost = new URL(prodUrl).hostname;
if (/127\.0\.0\.1|localhost/i.test(prodHost)) {
  console.error("Refusing: DATABASE looks local, expected production");
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const dumpPath = join(backupDir, `billoxi-prod-${stamp}.dump`);
const isolatedAdmin = "postgresql://postgres@127.0.0.1:55432/postgres";
const restoreDb = "billoxi_shopravi_init_verify";
const restoreUrl = `postgresql://postgres@127.0.0.1:55432/${restoreDb}`;

const mode = process.argv[2] || "all"; // backup | restore | inspect | all

function run(bin, args, opts = {}) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    env: { ...process.env, ...(opts.env || {}) },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    console.error(result.stderr || result.stdout || `${bin} failed`);
    process.exit(result.status || 1);
  }
  return result;
}

async function inspect(url, label) {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const invoiceCols = await prisma.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'OrderInvoiceStatus'`,
    );
    const reservationCols = await prisma.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'DocumentNumberReservation'`,
    );
    const hwCols = await prisma.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'DocumentNumberHighWater'`,
    );
    const eventCols = await prisma.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'DocumentEventLog'`,
    );
    const hasInvScope = invoiceCols.some((c) => c.column_name === "numberingScope");
    const hasResScope = reservationCols.some((c) => c.column_name === "numberingScope");
    const hasResGen = reservationCols.some((c) => c.column_name === "generation");
    const hasResTest = reservationCols.some((c) => c.column_name === "shopifyTestOrder");
    const hasHwGen = hwCols.some((c) => c.column_name === "generation");
    const hasHwActive = hwCols.some((c) => c.column_name === "activeLastAllocatedSequence");
    const hasEventMeta = eventCols.some((c) => c.column_name === "meta");
    const hasEventPayload = eventCols.some((c) => c.column_name === "payload");

    const invoices = await prisma.$queryRawUnsafe(
      `SELECT id, "orderGid", "documentNumber", sequence, "lifecycleStatus",
              "voidedAt", "archivedAt", "invoicedAt", "createdAt", "updatedAt",
              ${hasInvScope ? `"numberingScope"` : `'live'::text AS "numberingScope"`},
              ("financialSnapshot"->>'shopifyTestOrder') AS snapshot_test,
              ("financialSnapshot"->>'issueFinancialStatus') AS snapshot_fin,
              ("financialSnapshot"->>'issuePaidAmount') AS snapshot_paid,
              ("financialSnapshot"->>'issueRefundedAmount') AS snapshot_refunded,
              ("financialSnapshot"->>'total') AS snapshot_total,
              ("financialSnapshot"->>'orderName') AS snapshot_order_name
       FROM "OrderInvoiceStatus"
       WHERE shop = $1
       ORDER BY "invoicedAt" ASC NULLS LAST, "createdAt" ASC`,
      SHOP,
    );

    const reservations = await prisma.$queryRawUnsafe(
      `SELECT id, "documentNumber", sequence, "lifecycleStatus",
              ${hasResGen ? `generation` : `1 AS generation`},
              ${hasResScope ? `"numberingScope"` : `'live'::text AS "numberingScope"`},
              ${hasResTest ? `"shopifyTestOrder"` : `NULL::boolean AS "shopifyTestOrder"`},
              ${
                reservationCols.some((c) => c.column_name === "protectedFinancialHistory")
                  ? `"protectedFinancialHistory"`
                  : `NULL::boolean AS "protectedFinancialHistory"`
              },
              ${
                reservationCols.some((c) => c.column_name === "unissued")
                  ? `unissued`
                  : `NULL::boolean AS unissued`
              },
              "orderGid", "documentId", "allocatedAt"
       FROM "DocumentNumberReservation"
       WHERE shop = $1 AND "documentType" = 'invoice'
       ORDER BY sequence ASC NULLS LAST, "allocatedAt" ASC`,
      SHOP,
    );

    const hw = await prisma.$queryRawUnsafe(
      `SELECT "documentType", "seriesKey", "lastAllocatedSequence",
              ${hasHwGen ? `generation` : `1 AS generation`},
              ${
                hasHwActive
                  ? `"activeLastAllocatedSequence"`
                  : `NULL::int AS "activeLastAllocatedSequence"`
              },
              "updatedAt"
       FROM "DocumentNumberHighWater"
       WHERE shop = $1
       ORDER BY "documentType", "seriesKey"`,
      SHOP,
    );

    const invHw = await prisma.$queryRawUnsafe(
      `SELECT "lastAllocatedSequence", "updatedAt"
       FROM "InvoiceNumberHighWater"
       WHERE shop = $1`,
      SHOP,
    );

    const resetEvents = await prisma
      .$queryRawUnsafe(
        `SELECT id, generation, "previousGeneration", "previousLastAllocatedSequence",
              "startingNumber", "nextDocumentNumber", "createdAt"
       FROM "DocumentNumberResetEvent"
       WHERE shop = $1 AND "documentType" = 'invoice'
       ORDER BY "createdAt" ASC`,
        SHOP,
      )
      .catch(() => []);

    const metaExpr = hasEventMeta
      ? `LEFT(COALESCE(meta::text, ''), 240)`
      : hasEventPayload
        ? `LEFT(COALESCE(payload::text, ''), 240)`
        : `''`;
    const events = await prisma.$queryRawUnsafe(
      `SELECT id, "documentKind", "documentNumber", "orderGid", action, "createdAt",
              ${metaExpr} AS meta_preview
       FROM "DocumentEventLog"
       WHERE shop = $1 AND "documentKind" = 'invoice'
       ORDER BY "createdAt" ASC`,
      SHOP,
    );

    const emailEvents = await prisma.$queryRawUnsafe(
      `SELECT id, "documentKind", "documentNumber", "orderGid", action, "createdAt"
       FROM "DocumentEventLog"
       WHERE shop = $1
         AND (
           action ILIKE '%email%'
           OR action ILIKE '%smtp%'
           OR action ILIKE '%send%'
         )
       ORDER BY "createdAt" ASC`,
      SHOP,
    );

    const downloadEvents = await prisma.$queryRawUnsafe(
      `SELECT id, "documentKind", "documentNumber", "orderGid", action, "createdAt"
       FROM "DocumentEventLog"
       WHERE shop = $1
         AND (
           action ILIKE '%download%'
           OR action ILIKE '%pdf%'
           OR action ILIKE '%print%'
           OR action ILIKE '%export%'
         )
       ORDER BY "createdAt" ASC`,
      SHOP,
    );

    const creditNotes = await prisma.$queryRawUnsafe(
      `SELECT id, "orderGid", "invoiceId", "documentNumber", "voidedAt", "createdAt"
       FROM "OrderCreditNoteStatus"
       WHERE shop = $1
       ORDER BY "createdAt" ASC`,
      SHOP,
    );

    const modeRows = await prisma.$queryRawUnsafe(
      `SELECT mode, "updatedAt" FROM "ShopInvoiceNumberingMode" WHERE shop = $1`,
      SHOP,
    ).catch(() => []);

    const pending = await prisma.$queryRawUnsafe(
      `SELECT id, "orderGid", source, "createdAt"
       FROM "PendingGenuineInvoiceEvent"
       WHERE shop = $1
       ORDER BY "createdAt" ASC`,
      SHOP,
    ).catch(() => []);

    const settings = await prisma.$queryRawUnsafe(
      `SELECT "numberSeries", "invoiceSettings"
       FROM "ShopSettings"
       WHERE shop = $1
       LIMIT 1`,
      SHOP,
    );

    const otherSeries = await prisma.$queryRawUnsafe(
      `SELECT "documentType", "seriesKey", "lastAllocatedSequence", generation
       FROM "DocumentNumberHighWater"
       WHERE shop = $1 AND "documentType" <> 'invoice'
       ORDER BY "documentType"`,
      SHOP,
    );

    const sessions = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS n FROM "Session" WHERE shop = $1`,
      SHOP,
    );

    const classification = invoices.map((row) => {
      const testFlag =
        row.snapshot_test === "true"
          ? true
          : row.snapshot_test === "false"
            ? false
            : null;
      const paid = Number(row.snapshot_paid || 0);
      const refunded = Number(row.snapshot_refunded || 0);
      const fin = String(row.snapshot_fin || "").toUpperCase();
      const protectedFin =
        paid > 0.009 ||
        refunded > 0.009 ||
        ["PAID", "PARTIALLY_PAID", "REFUNDED", "PARTIALLY_REFUNDED"].includes(
          fin,
        );
      return {
        id: row.id,
        documentNumber: row.documentNumber,
        orderGid: row.orderGid,
        lifecycleStatus: row.lifecycleStatus,
        voidedAt: row.voidedAt,
        numberingScope: row.numberingScope,
        snapshot_test: testFlag,
        snapshot_fin: row.snapshot_fin,
        snapshot_paid: row.snapshot_paid,
        snapshot_refunded: row.snapshot_refunded,
        snapshot_total: row.snapshot_total,
        snapshot_order_name: row.snapshot_order_name,
        protectedFinancialHistory: protectedFin,
        likelyOfficialCustomerInvoice:
          testFlag !== true &&
          (protectedFin || row.lifecycleStatus === "issued") &&
          !row.voidedAt,
      };
    });

    const liveInvoiceCount = invoices.length;
    const issuedActive = invoices.filter(
      (r) => !r.voidedAt && (r.lifecycleStatus || "issued") === "issued",
    );
    const genuineSuspects = classification.filter(
      (c) => c.likelyOfficialCustomerInvoice || c.snapshot_test === false,
    );
    const verifiedTests = classification.filter((c) => c.snapshot_test === true);
    const unknownTests = classification.filter((c) => c.snapshot_test == null);

    const report = {
      label,
      inspectedAt: new Date().toISOString(),
      shop: SHOP,
      liveInvoiceCount,
      issuedActiveCount: issuedActive.length,
      creditNoteCount: creditNotes.length,
      reservationCount: reservations.length,
      invoiceEventCount: events.length,
      emailEventCount: emailEvents.length,
      downloadEventCount: downloadEvents.length,
      numberingMode: modeRows[0] || null,
      pendingGenuineEvents: pending,
      invoiceHighWater: invHw[0] || null,
      documentHighWater: hw,
      otherSeriesHighWater: otherSeries,
      resetEvents,
      invoices: classification,
      reservations: reservations.map((r) => ({
        documentNumber: r.documentNumber,
        sequence: r.sequence,
        lifecycleStatus: r.lifecycleStatus,
        generation: r.generation,
        numberingScope: r.numberingScope,
        shopifyTestOrder: r.shopifyTestOrder,
        protectedFinancialHistory: r.protectedFinancialHistory,
        unissued: r.unissued,
        orderGid: r.orderGid,
        documentId: r.documentId,
      })),
      events: events.map((e) => ({
        action: e.action,
        documentNumber: e.documentNumber,
        orderGid: e.orderGid,
        createdAt: e.createdAt,
        meta_preview: e.meta_preview,
      })),
      emailEvents,
      downloadEvents,
      creditNotes,
      numberSeries: settings[0]?.numberSeries ?? null,
      invoiceSettings: settings[0]?.invoiceSettings ?? null,
      sessionCount: sessions[0]?.n ?? 0,
      summary: {
        verifiedTestInvoices: verifiedTests.length,
        unknownTestFlagInvoices: unknownTests.length,
        genuineSuspectInvoices: genuineSuspects.length,
        ownerClaimAllDeletedInternalTests: liveInvoiceCount === 0,
        blockerIfAny:
          issuedActive.length > 0
            ? "Active issued Billoxi invoices still exist"
            : genuineSuspects.length > 0
              ? "Historical rows look like possible official invoices"
              : reservations.some(
                    (r) =>
                      r.shopifyTestOrder === false ||
                      r.protectedFinancialHistory === true,
                  ) && liveInvoiceCount === 0
                ? "No live invoices, but reservations retain protected/genuine flags — one-time init requires explicit owner+accounting attestation"
                : liveInvoiceCount === 0 &&
                    reservations.every(
                      (r) =>
                        r.lifecycleStatus === "deleted" ||
                        r.lifecycleStatus === "released" ||
                        r.lifecycleStatus === "deleted-draft",
                    )
                  ? null
                  : liveInvoiceCount === 0
                    ? "No live invoices; reservation evidence incomplete or mixed"
                    : "Live invoices remain",
      },
    };

    const outPath = join(
      backupDir,
      `shopravi-inspect-${label}-${stamp}.json`,
    );
    writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(
      JSON.stringify(
        {
          label,
          outPath,
          fingerprint: createHash("sha256")
            .update(JSON.stringify(report.summary))
            .digest("hex")
            .slice(0, 16),
          summary: report.summary,
          liveInvoiceCount,
          issuedActiveCount: issuedActive.length,
          reservationCount: reservations.length,
          invoiceHw: invHw[0]?.lastAllocatedSequence ?? null,
          docHw: hw.find((h) => h.documentType === "invoice") || null,
          numberingMode: modeRows[0]?.mode ?? "missing",
          emailEvents: emailEvents.length,
          downloadEvents: downloadEvents.length,
          creditNotes: creditNotes.length,
          invoices: classification.map((c) => ({
            n: c.documentNumber,
            test: c.snapshot_test,
            fin: c.snapshot_fin,
            paid: c.snapshot_paid,
            scope: c.numberingScope,
            status: c.lifecycleStatus,
            suspect: c.likelyOfficialCustomerInvoice,
          })),
          reservations: report.reservations.map((r) => ({
            n: r.documentNumber,
            status: r.lifecycleStatus,
            test: r.shopifyTestOrder,
            protected: r.protectedFinancialHistory,
            gen: r.generation,
            scope: r.numberingScope,
          })),
        },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (mode === "backup" || mode === "all") {
  console.log(JSON.stringify({ step: "backup", dumpPath, host: prodHost }));
  run(join(PG, "pg_dump.exe"), [
    `--dbname=${prodUrl}`,
    "--format=custom",
    "--no-owner",
    "--no-acl",
    `--file=${dumpPath}`,
  ]);
  const bytes = readFileSync(dumpPath).byteLength;
  console.log(JSON.stringify({ step: "backup-done", bytes, dumpPath }));
}

if (mode === "restore" || mode === "all") {
  const useDump =
    mode === "restore" && process.argv[3]
      ? process.argv[3]
      : dumpPath ||
        join(backupDir, "billoxi-prod-2026-12-17T20-00-41-970Z.dump");
  console.log(JSON.stringify({ step: "restore", restoreDb, useDump }));
  spawnSync(
    join(PG, "psql.exe"),
    [
      isolatedAdmin,
      "-c",
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${restoreDb}' AND pid <> pg_backend_pid();`,
    ],
    { encoding: "utf8" },
  );
  run(join(PG, "psql.exe"), [
    isolatedAdmin,
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `DROP DATABASE IF EXISTS ${restoreDb};`,
  ]);
  run(join(PG, "psql.exe"), [
    isolatedAdmin,
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `CREATE DATABASE ${restoreDb};`,
  ]);
  const restore = spawnSync(
    join(PG, "pg_restore.exe"),
    [`--dbname=${restoreUrl}`, "--no-owner", "--no-acl", useDump],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const restoreErr = `${restore.stderr || ""}${restore.stdout || ""}`;
  const vaultOnly =
    /supabase_vault|vault\.secrets/i.test(restoreErr) &&
    !/ERROR:  relation \"OrderInvoiceStatus\" does not exist/i.test(restoreErr);
  if (restore.status !== 0 && !vaultOnly) {
    console.error(restoreErr || "pg_restore failed");
    process.exit(restore.status || 1);
  }
  console.log(
    JSON.stringify({
      step: "restore-done",
      restoreUrl,
      vaultLimitation: vaultOnly,
      status: restore.status,
    }),
  );
}

if (mode === "inspect-prod") {
  await inspect(prodUrl, "prod-readonly");
} else if (mode === "inspect" || mode === "all") {
  await inspect(restoreUrl, "isolated-restore");
}

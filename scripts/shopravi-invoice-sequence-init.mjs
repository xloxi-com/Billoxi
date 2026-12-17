/**
 * One-time Shopravi-only LIVE invoice sequence initialization.
 *
 * Updates ONLY:
 *   - DocumentNumberHighWater (INV- series): generation++, activeLastAllocated=NULL
 *   - ShopSettings.numberSeries.invoice.nextSequence = 1  (jsonb path only)
 *   - DocumentNumberResetEvent + DocumentEventLog audit rows (insert)
 *
 * Does NOT replace the ShopSettings row. Does NOT touch templates, store
 * details, email, tax/currency, auto-invoice, other series, or other shops.
 *
 * Usage:
 *   node scripts/shopravi-invoice-sequence-init.mjs dry-run --url <DATABASE_URL>
 *   node scripts/shopravi-invoice-sequence-init.mjs apply --url <DATABASE_URL> \
 *     --confirm-owner "PREVIOUS_BILLOXI_INVOICES_WERE_INTERNAL_TESTS_ONLY" \
 *     --confirm-accounting "NUMBERS_NOT_USED_IN_ACCOUNTS_OR_OTHER_SYSTEMS"
 *   # production also requires:
 *     --approve-production "APPROVE_SHOPRAVI_INVOICE_SEQUENCE_INIT"
 *   node scripts/shopravi-invoice-sequence-init.mjs verify --url <DATABASE_URL>
 */
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";

const SHOP = "shopravi-nl.myshopify.com";
const OWNER_PHRASE = "PREVIOUS_BILLOXI_INVOICES_WERE_INTERNAL_TESTS_ONLY";
const ACCOUNTING_PHRASE = "NUMBERS_NOT_USED_IN_ACCOUNTS_OR_OTHER_SYSTEMS";
const PROD_APPROVAL = "APPROVE_SHOPRAVI_INVOICE_SEQUENCE_INIT";
const SERIES_KEY = "INV-\u001f";

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(name);
  if (idx < 0) return fallback;
  return process.argv[idx + 1] ?? fallback;
}

const mode = process.argv[2];
if (!["dry-run", "apply", "verify"].includes(mode)) {
  console.error(
    "Usage: node scripts/shopravi-invoice-sequence-init.mjs dry-run|apply|verify --url <url>",
  );
  process.exit(1);
}

const url =
  arg("--url") ||
  process.env.DATABASE_URL ||
  "postgresql://postgres@127.0.0.1:55432/billoxi_shopravi_init_verify";

const isLocalUrl = /127\.0\.0\.1|localhost/i.test(url);
const prisma = new PrismaClient({ datasources: { db: { url } } });

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

function fingerprint(value) {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

function asIso(value) {
  if (value == null) return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return String(value);
}

function redactSettings(row) {
  if (!row) return null;
  const smtp = row.smtpSettings && typeof row.smtpSettings === "object"
    ? { ...row.smtpSettings, password: row.smtpSettings.password ? "[redacted]" : "" }
    : row.smtpSettings;
  return {
    ...row,
    smtpSettings: smtp,
    createdAt: asIso(row.createdAt),
    updatedAt: asIso(row.updatedAt),
    salesOrderNumbersSyncedAt: asIso(row.salesOrderNumbersSyncedAt),
    draftOrderNumbersSyncedAt: asIso(row.draftOrderNumbersSyncedAt),
    returnOrderNumbersSyncedAt: asIso(row.returnOrderNumbersSyncedAt),
    invoiceOrderNumbersSyncedAt: asIso(row.invoiceOrderNumbersSyncedAt),
  };
}

function diffJson(before, after, path = "") {
  const changes = [];
  if (stableStringify(before) === stableStringify(after)) return changes;
  const bObj = before && typeof before === "object" && !Array.isArray(before);
  const aObj = after && typeof after === "object" && !Array.isArray(after);
  if (!bObj || !aObj) {
    changes.push({ path: path || "(root)", before, after });
    return changes;
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const next = path ? `${path}.${key}` : key;
    if (!(key in before)) {
      changes.push({ path: next, before: undefined, after: after[key] });
    } else if (!(key in after)) {
      changes.push({ path: next, before: before[key], after: undefined });
    } else {
      changes.push(...diffJson(before[key], after[key], next));
    }
  }
  return changes;
}

async function snapshotMerchantSettings() {
  const settingsRows = await prisma.$queryRaw`
    SELECT id, shop, "storeDetails", "smtpSettings", "emailTemplates",
           "selectedTemplates", "numberSeries", "numberBackfillUndo",
           "creditNoteSettings", "invoiceSettings", "multiCurrencySettings",
           "setupGuide",
           "salesOrderNumbersSyncedAt", "draftOrderNumbersSyncedAt",
           "returnOrderNumbersSyncedAt", "invoiceOrderNumbersSyncedAt",
           "createdAt", "updatedAt"
    FROM "ShopSettings"
    WHERE shop = ${SHOP}
    LIMIT 1
  `;
  const templates = await prisma.$queryRaw`
    SELECT id, shop, "documentType", "templateId", settings, "createdAt", "updatedAt"
    FROM "TemplateCustomization"
    WHERE shop = ${SHOP}
    ORDER BY "documentType", "templateId"
  `;
  const settings = settingsRows[0] || null;
  return {
    settings: redactSettings(settings),
    settingsFingerprint: fingerprint(redactSettings(settings)),
    templateCount: templates.length,
    templateFingerprint: fingerprint(
      templates.map((t) => ({
        documentType: t.documentType,
        templateId: t.templateId,
        settings: t.settings,
      })),
    ),
    templates: templates.map((t) => ({
      documentType: t.documentType,
      templateId: t.templateId,
      settingsHash: fingerprint(t.settings),
      updatedAt: t.updatedAt,
    })),
  };
}

async function loadState() {
  const invoices = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS n FROM "OrderInvoiceStatus" WHERE shop = ${SHOP}
  `;
  const creditNotes = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS n FROM "OrderCreditNoteStatus" WHERE shop = ${SHOP}
  `;
  const hw = await prisma.$queryRaw`
    SELECT *
    FROM "DocumentNumberHighWater"
    WHERE shop = ${SHOP}
      AND "documentType" = 'invoice'
      AND "seriesKey" = ${SERIES_KEY}
    LIMIT 1
  `;
  const invHw = await prisma.$queryRaw`
    SELECT * FROM "InvoiceNumberHighWater" WHERE shop = ${SHOP} LIMIT 1
  `;
  const reservations = await prisma.$queryRaw`
    SELECT "documentNumber", "lifecycleStatus", generation, "orderGid", "documentId"
    FROM "DocumentNumberReservation"
    WHERE shop = ${SHOP} AND "documentType" = 'invoice'
    ORDER BY sequence NULLS LAST, "allocatedAt"
  `;
  const settings = await prisma.$queryRaw`
    SELECT "numberSeries" FROM "ShopSettings" WHERE shop = ${SHOP} LIMIT 1
  `;
  const otherHw = await prisma.$queryRaw`
    SELECT "documentType", "seriesKey", "lastAllocatedSequence", generation,
           "activeLastAllocatedSequence"
    FROM "DocumentNumberHighWater"
    WHERE shop = ${SHOP}
      AND NOT ("documentType" = 'invoice' AND "seriesKey" = ${SERIES_KEY})
    ORDER BY "documentType", "seriesKey"
  `;
  const merchant = await snapshotMerchantSettings();
  return {
    liveInvoices: invoices[0]?.n ?? 0,
    creditNotes: creditNotes[0]?.n ?? 0,
    hw: hw[0] || null,
    invHw: invHw[0] || null,
    reservations,
    numberSeries: settings[0]?.numberSeries || {},
    otherHw,
    merchant,
  };
}

function assertEligible(state) {
  const errors = [];
  if (state.liveInvoices !== 0) {
    errors.push(`live invoices = ${state.liveInvoices} (must be 0)`);
  }
  if (state.creditNotes !== 0) {
    errors.push(`credit notes = ${state.creditNotes} (must be 0)`);
  }
  const invoiceSeries = state.numberSeries?.invoice || {};
  if ((invoiceSeries.prefix || "INV-") !== "INV-") {
    errors.push(`invoice prefix is ${invoiceSeries.prefix}, expected INV-`);
  }
  if (errors.length) {
    throw new Error(`Shopravi init blocked: ${errors.join("; ")}`);
  }
}

function assertProductionGates() {
  if (isLocalUrl) return;
  if (arg("--approve-production") !== PROD_APPROVAL) {
    throw new Error(
      `Refusing non-local apply without --approve-production "${PROD_APPROVAL}"`,
    );
  }
}

async function applyInit(state) {
  const owner = arg("--confirm-owner");
  const accounting = arg("--confirm-accounting");
  if (owner !== OWNER_PHRASE || accounting !== ACCOUNTING_PHRASE) {
    throw new Error(
      "apply requires exact --confirm-owner and --confirm-accounting attestation phrases",
    );
  }
  assertProductionGates();

  const previousGeneration = state.hw?.generation ?? 1;
  const previousLast = state.hw?.lastAllocatedSequence ?? null;
  const nextGeneration = previousGeneration + 1;
  const startingNumber =
    state.numberSeries?.invoice?.startingNumber || "000001";
  const startSeq = Number.parseInt(startingNumber, 10);
  const start = Number.isFinite(startSeq) && startSeq > 0 ? startSeq : 1;
  const preview =
    "INV-" +
    String(start).padStart(Math.max(String(startingNumber).length, 6), "0");

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${SHOP}), hashtext(${"invoice:" + SERIES_KEY}))
    `;

    const live = await tx.$queryRaw`
      SELECT COUNT(*)::int AS n FROM "OrderInvoiceStatus" WHERE shop = ${SHOP}
    `;
    const cn = await tx.$queryRaw`
      SELECT COUNT(*)::int AS n FROM "OrderCreditNoteStatus" WHERE shop = ${SHOP}
    `;
    if ((live[0]?.n ?? 0) !== 0 || (cn[0]?.n ?? 0) !== 0) {
      throw new Error("Race: live invoices or credit notes appeared");
    }

    // INV- high-water only: bump generation, clear active floor.
    // Permanent lastAllocatedSequence is intentionally preserved.
    await tx.$executeRaw`
      INSERT INTO "DocumentNumberHighWater" (
        id, shop, "documentType", "seriesKey", "lastAllocatedSequence",
        generation, "activeLastAllocatedSequence", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${SHOP},
        'invoice',
        ${SERIES_KEY},
        ${previousLast ?? 0},
        ${nextGeneration},
        NULL,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT ("shop", "documentType", "seriesKey") DO UPDATE
      SET
        generation = ${nextGeneration},
        "activeLastAllocatedSequence" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
    `;

    await tx.$executeRaw`
      INSERT INTO "DocumentNumberResetEvent" (
        id, shop, "documentType", "seriesKey", generation, "previousGeneration",
        "previousLastAllocatedSequence", "startingNumber", "nextDocumentNumber",
        "createdAt"
      )
      VALUES (
        ${randomUUID()},
        ${SHOP},
        'invoice',
        ${SERIES_KEY},
        ${nextGeneration},
        ${previousGeneration},
        ${previousLast},
        ${startingNumber},
        ${preview},
        CURRENT_TIMESTAMP
      )
    `;

    // ONLY numberSeries.invoice.nextSequence — no full-row replace.
    await tx.$executeRaw`
      UPDATE "ShopSettings"
      SET
        "numberSeries" = jsonb_set(
          COALESCE("numberSeries", '{}'::jsonb),
          '{invoice,nextSequence}',
          to_jsonb(${start}::int),
          true
        ),
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${SHOP}
    `;

    await tx.$executeRaw`
      INSERT INTO "DocumentEventLog" (
        id, shop, action, "documentKind", "documentNumber", "orderGid",
        "processType", message, "createdAt"
      )
      VALUES (
        ${"evt_" + randomUUID().replace(/-/g, "").slice(0, 24)},
        ${SHOP},
        ${"sequence-initialized"},
        'invoice',
        ${preview},
        NULL,
        'shopravi-one-time-init',
        ${"Owner+accounting attested prior Billoxi invoices were internal tests only; only invoice.nextSequence and INV- active floor were initialized. Templates/settings otherwise unchanged. Order.test unchanged."},
        CURRENT_TIMESTAMP
      )
    `;
  });

  return {
    previousGeneration,
    nextGeneration,
    previousLastAllocatedSequence: previousLast,
    nextSequence: start,
    preview,
  };
}

async function verifyPreview() {
  const hw = await prisma.$queryRaw`
    SELECT generation, "lastAllocatedSequence", "activeLastAllocatedSequence"
    FROM "DocumentNumberHighWater"
    WHERE shop = ${SHOP}
      AND "documentType" = 'invoice'
      AND "seriesKey" = ${SERIES_KEY}
    LIMIT 1
  `;
  const settings = await prisma.$queryRaw`
    SELECT "numberSeries" FROM "ShopSettings" WHERE shop = ${SHOP} LIMIT 1
  `;
  const invoice = settings[0]?.numberSeries?.invoice || {};
  const generation = hw[0]?.generation ?? 1;
  const isolated = generation > 1;
  const floor = isolated
    ? (hw[0]?.activeLastAllocatedSequence ?? null)
    : (hw[0]?.lastAllocatedSequence ?? null);
  const start = Number.parseInt(invoice.startingNumber || "000001", 10) || 1;
  const width = Math.max(String(invoice.startingNumber || "000001").length, 6);
  const nextSeq =
    typeof invoice.nextSequence === "number" &&
    invoice.nextSequence > (floor ?? 0)
      ? invoice.nextSequence
      : floor == null
        ? start
        : floor + 1;
  return {
    generation,
    isolated,
    permanentLastAllocated: hw[0]?.lastAllocatedSequence ?? null,
    activeLastAllocated: hw[0]?.activeLastAllocatedSequence ?? null,
    settingsNextSequence: invoice.nextSequence ?? null,
    floor,
    nextSeq,
    preview: `INV-${String(nextSeq).padStart(width, "0")}`,
    prefix: invoice.prefix || "INV-",
    startingNumber: invoice.startingNumber || null,
  };
}

function classifySettingsDiff(changes) {
  const allowed = new Set([
    "updatedAt",
    "numberSeries.invoice.nextSequence",
  ]);
  const unexpected = [];
  const expected = [];
  for (const change of changes) {
    if (allowed.has(change.path) || change.path === "numberSeries.invoice.nextSequence") {
      expected.push(change);
    } else if (change.path === "updatedAt") {
      expected.push(change);
    } else {
      unexpected.push(change);
    }
  }
  return { expected, unexpected };
}

const state = await loadState();
assertEligible(state);

const report = {
  mode,
  shop: SHOP,
  seriesKey: SERIES_KEY,
  databaseIsLocal: isLocalUrl,
  before: {
    liveInvoices: state.liveInvoices,
    creditNotes: state.creditNotes,
    hw: state.hw,
    invHw: state.invHw,
    reservationCount: state.reservations.length,
    reservations: state.reservations,
    invoiceSettingsSeries: state.numberSeries.invoice || null,
    otherSeriesHighWater: state.otherHw,
    merchant: {
      settingsFingerprint: state.merchant.settingsFingerprint,
      templateCount: state.merchant.templateCount,
      templateFingerprint: state.merchant.templateFingerprint,
      templates: state.merchant.templates,
      numberSeries: state.merchant.settings?.numberSeries ?? null,
      selectedTemplates: state.merchant.settings?.selectedTemplates ?? null,
      invoiceSettings: state.merchant.settings?.invoiceSettings ?? null,
      emailTemplatesVersion:
        state.merchant.settings?.emailTemplates?.version ?? null,
      storeDetailsName: state.merchant.settings?.storeDetails?.name ?? null,
      multiCurrencySettings:
        state.merchant.settings?.multiCurrencySettings ?? null,
      creditNoteSettings: state.merchant.settings?.creditNoteSettings ?? null,
    },
  },
};

if (mode === "dry-run") {
  report.proposed = {
    shopSettingsUpdate:
      "jsonb_set(numberSeries, '{invoice,nextSequence}', 1) only — no full-row replace",
    highWaterUpdate:
      "INV- series generation++, activeLastAllocatedSequence=NULL; permanent lastAllocated preserved",
    auditInserts: ["DocumentNumberResetEvent", "DocumentEventLog"],
    previewAfter: "INV-000001",
    untouched: [
      "storeDetails",
      "selectedTemplates",
      "TemplateCustomization",
      "emailTemplates",
      "invoiceSettings",
      "creditNoteSettings",
      "multiCurrencySettings",
      "smtpSettings",
      "other numberSeries modules",
      "other shops",
    ],
  };
  report.eligibility = {
    liveInvoicesZero: true,
    creditNotesZero: true,
    ownerPhraseRequired: OWNER_PHRASE,
    accountingPhraseRequired: ACCOUNTING_PHRASE,
    productionApprovalRequiredIfRemote: PROD_APPROVAL,
  };
} else if (mode === "apply") {
  const beforeMerchant = state.merchant;
  const beforeOtherHw = state.otherHw;
  report.applied = await applyInit(state);
  report.after = await verifyPreview();
  const afterMerchant = await snapshotMerchantSettings();
  const afterOtherHw = (
    await loadState()
  ).otherHw;

  const settingsDiff = diffJson(
    beforeMerchant.settings,
    afterMerchant.settings,
  );
  const classified = classifySettingsDiff(settingsDiff);
  const templateUnchanged =
    beforeMerchant.templateFingerprint === afterMerchant.templateFingerprint;
  const otherHwUnchanged =
    stableStringify(beforeOtherHw) === stableStringify(afterOtherHw);

  report.settingsDiff = classified;
  report.templatesUnchanged = templateUnchanged;
  report.otherSeriesHighWaterUnchanged = otherHwUnchanged;
  report.afterMerchant = {
    settingsFingerprint: afterMerchant.settingsFingerprint,
    templateFingerprint: afterMerchant.templateFingerprint,
    numberSeriesInvoice: afterMerchant.settings?.numberSeries?.invoice ?? null,
  };

  if (!templateUnchanged || !otherHwUnchanged || classified.unexpected.length) {
    report.pass = false;
    report.blocker = {
      templatesUnchanged: templateUnchanged,
      otherSeriesHighWaterUnchanged: otherHwUnchanged,
      unexpectedSettingsChanges: classified.unexpected,
    };
    console.error(JSON.stringify(report, null, 2));
    await prisma.$disconnect();
    process.exit(2);
  }
  report.pass =
    report.after.preview === "INV-000001" &&
    report.after.settingsNextSequence === 1 &&
    report.after.activeLastAllocated === null;
} else if (mode === "verify") {
  report.after = await verifyPreview();
  report.pass = report.after.preview === "INV-000001";
}

const outDir = join(process.env.LOCALAPPDATA || ".", "billoxi-prod-backups");
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outPath = join(outDir, `shopravi-init-${mode}-${stamp}.json`);
writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, outPath }, null, 2));

await prisma.$disconnect();
if (mode === "apply" && report.pass === false) process.exit(2);
if (mode === "verify" && report.pass === false) process.exit(2);

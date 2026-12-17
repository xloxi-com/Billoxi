import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  formatNumberSeriesValue,
  parseNumberSeriesDigits,
  type NumberSeriesEntry,
} from "./number-series";
import {
  loadNumberSeriesForShop,
  saveNumberSeriesForShop,
} from "./shop-settings.server";
import {
  acquireDocumentNumberLock,
  peekNextDocumentNumber,
  readDocumentNumberSeriesState,
} from "./transaction-number.server";
import { seriesKeyFromEntry } from "./transaction-number";
import {
  RetryableDatabaseError,
  withBoundedDatabaseRetry,
} from "./db-retry.server";

type QueryClient = Pick<
  Prisma.TransactionClient,
  "$queryRaw" | "$executeRaw" | "$queryRawUnsafe"
>;

export type InvoiceTestResetEligibility = {
  eligible: boolean;
  reason: string;
  documentType: "invoice";
  prefix: string;
  startingNumber: string;
  currentNextNumber: string;
  currentDocumentCount: number;
  numberAfterReset: string;
  lastAllocatedNumber: string | null;
  suggestedPrefix: string;
  alternative: string | null;
};

function moneyAmountPositive(value: unknown): boolean {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0.009;
}

export function snapshotHasProtectedFinancialHistory(
  snapshot: Record<string, unknown> | null,
): boolean {
  if (!snapshot) return false;
  if (moneyAmountPositive(snapshot.issuePaidAmount)) return true;
  if (moneyAmountPositive(snapshot.issueRefundedAmount)) return true;
  const status = String(snapshot.issueFinancialStatus || "")
    .trim()
    .toUpperCase();
  return (
    status === "PAID" ||
    status === "PARTIALLY_PAID" ||
    status === "REFUNDED" ||
    status === "PARTIALLY_REFUNDED"
  );
}

function startingSequence(entry: NumberSeriesEntry): number {
  const parsed = Number.parseInt(entry.startingNumber, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 1;
}

function suggestedIsolatedPrefix(prefix: string): string {
  const base = (prefix || "INV-").trim() || "INV-";
  return base.toUpperCase().startsWith("TEST-") ? `${base}X` : `TEST-${base}`;
}

function isMissingRelationOrColumn(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /\b42P01\b/.test(message) ||
    /\b42703\b/.test(message) ||
    /does not exist/i.test(message)
  );
}

export async function recordInvoiceReservationEvidence(
  shop: string,
  invoiceId: string,
  snapshot: Record<string, unknown> | null,
  options?: { unissued?: boolean; db?: QueryClient },
): Promise<void> {
  const db = options?.db ?? prisma;
  const shopifyTestOrder =
    snapshot?.shopifyTestOrder === true
      ? true
      : snapshot?.shopifyTestOrder === false
        ? false
        : null;
  const protectedFinancialHistory = snapshotHasProtectedFinancialHistory(snapshot);
  const unissued = options?.unissued === true && !snapshot;
  try {
    await db.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET
        "shopifyTestOrder" = ${shopifyTestOrder},
        "protectedFinancialHistory" = ${protectedFinancialHistory},
        "unissued" = ${unissued}
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "documentId" = ${invoiceId}
    `;
  } catch (error) {
    if (!isMissingRelationOrColumn(error)) throw error;
  }
}

async function loadLiveInvoiceCount(shop: string, db: QueryClient): Promise<number> {
  const rows = await db.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
  `;
  return rows[0]?.n ?? 0;
}

export async function evaluateInvoiceTestReset(
  shop: string,
  db: QueryClient = prisma,
): Promise<InvoiceTestResetEligibility> {
  const series = (await loadNumberSeriesForShop(shop)).invoice;
  const seriesKey = seriesKeyFromEntry(series);
  const peek = await peekNextDocumentNumber(shop, "invoice", series, db);
  const start = startingSequence(series);
  const numberAfterReset = formatNumberSeriesValue(series, start);
  const liveCount = await loadLiveInvoiceCount(shop, db);
  const lastAllocatedNumber =
    peek.lastAllocatedSequence == null
      ? null
      : formatNumberSeriesValue(series, peek.lastAllocatedSequence);
  const suggestedPrefix = suggestedIsolatedPrefix(series.prefix);
  const blocked = (
    reason: string,
    alternative: string | null = `Use a separate unused prefix such as ${suggestedPrefix} for isolated testing. The live ${series.prefix || "INV-"} sequence stays protected.`,
  ): InvoiceTestResetEligibility => ({
    eligible: false,
    reason,
    documentType: "invoice",
    prefix: series.prefix,
    startingNumber: series.startingNumber,
    currentNextNumber: peek.documentNumber,
    currentDocumentCount: liveCount,
    numberAfterReset,
    lastAllocatedNumber,
    suggestedPrefix,
    alternative,
  });

  if (liveCount > 0) {
    return blocked(
      `Reset is blocked because ${liveCount} live invoice${liveCount === 1 ? "" : "s"} still exist.`,
      null,
    );
  }

  const creditNotes = await db.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n
    FROM "OrderCreditNoteStatus"
    WHERE shop = ${shop}
  `;
  if ((creditNotes[0]?.n ?? 0) > 0) {
    return blocked(
      "Reset is blocked because credit-note financial history still exists for this shop.",
    );
  }

  let reservations: Array<{
    documentNumber: string;
    lifecycleStatus: string;
    shopifyTestOrder: boolean | null;
    protectedFinancialHistory: boolean | null;
    unissued: boolean | null;
    generation: number | null;
  }> = [];
  try {
    reservations = await db.$queryRaw`
      SELECT "documentNumber", "lifecycleStatus", "shopifyTestOrder",
             "protectedFinancialHistory", unissued, generation
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "seriesKey" = ${seriesKey}
    `;
  } catch (error) {
    if (!isMissingRelationOrColumn(error)) throw error;
    reservations = await db.$queryRaw`
      SELECT "documentNumber", "lifecycleStatus",
             NULL::boolean AS "shopifyTestOrder",
             NULL::boolean AS "protectedFinancialHistory",
             NULL::boolean AS unissued,
             1 AS generation
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "seriesKey" = ${seriesKey}
    `;
  }

  const seriesState = await readDocumentNumberSeriesState(
    shop,
    "invoice",
    seriesKey,
    db,
  );
  const currentGenerationReservations = reservations.filter(
    (row) => (row.generation ?? 1) === seriesState.generation,
  );

  for (const row of currentGenerationReservations) {
    if (row.protectedFinancialHistory === true) {
      return blocked(
        `Reset is blocked because ${row.documentNumber} has protected payment or refund history.`,
      );
    }
    if (row.shopifyTestOrder === true) {
      continue;
    }
    if (row.unissued === true && row.shopifyTestOrder !== false) {
      continue;
    }
    if (row.shopifyTestOrder === false) {
      return blocked(
        `Reset is blocked because ${row.documentNumber} is a genuine issued invoice.`,
      );
    }
    return blocked(
      `Reset is blocked because ${row.documentNumber} has unknown historical test status.`,
    );
  }

  const events = await db.$queryRaw<Array<{ documentNumber: string | null }>>`
    SELECT DISTINCT "documentNumber"
    FROM "DocumentEventLog"
    WHERE shop = ${shop}
      AND "documentKind" = 'invoice'
      AND "documentNumber" IS NOT NULL
  `;
  const verifiedNumbers = new Set(
    currentGenerationReservations
      .filter(
        (row) =>
          row.shopifyTestOrder === true ||
          (row.unissued === true && row.shopifyTestOrder !== false),
      )
      .map((row) => row.documentNumber),
  );
  for (const event of events) {
    const documentNumber = event.documentNumber?.trim() || "";
    if (!documentNumber) continue;
    if (series.prefix && !documentNumber.startsWith(series.prefix)) continue;
    if (series.suffix && !documentNumber.endsWith(series.suffix)) continue;
    if (!verifiedNumbers.has(documentNumber)) {
      if (seriesState.generation > 1) {
        const resetRows = await db.$queryRaw<Array<{ createdAt: Date }>>`
          SELECT "createdAt"
          FROM "DocumentNumberResetEvent"
          WHERE shop = ${shop}
            AND "documentType" = 'invoice'
            AND "seriesKey" = ${seriesKey}
          ORDER BY "createdAt" DESC
          LIMIT 1
        `;
        const resetAt = resetRows[0]?.createdAt;
        if (resetAt) {
          const recent = await db.$queryRaw<Array<{ n: number }>>`
            SELECT COUNT(*)::int AS n
            FROM "DocumentEventLog"
            WHERE shop = ${shop}
              AND "documentKind" = 'invoice'
              AND "documentNumber" = ${documentNumber}
              AND "createdAt" >= ${resetAt}
          `;
          if ((recent[0]?.n ?? 0) === 0) continue;
        }
      }
      return blocked(
        `Reset is blocked because historical invoice ${documentNumber} has unknown test status.`,
      );
    }
  }

  if (
    seriesState.generation === 1 &&
    seriesState.lastAllocatedSequence != null &&
    currentGenerationReservations.length === 0
  ) {
    return blocked(
      "Reset is blocked because permanent invoice numbering history exists without verified test evidence.",
    );
  }

  if (
    peek.lastAllocatedSequence == null &&
    currentGenerationReservations.length === 0 &&
    liveCount === 0
  ) {
    return {
      eligible: true,
      reason: "This invoice series has no protected numbering history.",
      documentType: "invoice",
      prefix: series.prefix,
      startingNumber: series.startingNumber,
      currentNextNumber: peek.documentNumber,
      numberAfterReset,
      currentDocumentCount: liveCount,
      lastAllocatedNumber,
      suggestedPrefix,
      alternative: null,
    };
  }

  return {
    eligible: true,
    reason: "Every historical invoice in this series is a verified test or unissued document.",
    documentType: "invoice",
    prefix: series.prefix,
    startingNumber: series.startingNumber,
    currentNextNumber: peek.documentNumber,
    numberAfterReset,
    currentDocumentCount: liveCount,
    lastAllocatedNumber,
    suggestedPrefix,
    alternative: null,
  };
}

export async function resetVerifiedTestInvoiceNumbering(
  shop: string,
  options?: { confirmed?: boolean; spoofedTestConfirmation?: boolean },
): Promise<InvoiceTestResetEligibility> {
  void options?.spoofedTestConfirmation;
  if (options?.confirmed !== true) {
    const eligibility = await evaluateInvoiceTestReset(shop);
    return {
      ...eligibility,
      eligible: false,
      reason: "Reset Test Numbering requires explicit confirmation.",
    };
  }

  const series = (await loadNumberSeriesForShop(shop)).invoice;
  const seriesKey = seriesKeyFromEntry(series);
  const start = startingSequence(series);

  await withBoundedDatabaseRetry(() => prisma.$transaction(async (tx) => {
    await acquireDocumentNumberLock(tx, shop, "invoice", seriesKey);
    const eligibility = await evaluateInvoiceTestReset(shop, tx);
    if (!eligibility.eligible) {
      throw new Error(eligibility.reason);
    }

    const state = await readDocumentNumberSeriesState(
      shop,
      "invoice",
      seriesKey,
      tx,
    );
    const nextGeneration = state.generation + 1;
    const nextDocumentNumber = formatNumberSeriesValue(series, start);

    await tx.$executeRaw`
      INSERT INTO "DocumentNumberHighWater" (
        id, shop, "documentType", "seriesKey", "lastAllocatedSequence",
        generation, "activeLastAllocatedSequence", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${shop},
        'invoice',
        ${seriesKey},
        ${state.lastAllocatedSequence ?? 0},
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
        ${shop},
        'invoice',
        ${seriesKey},
        ${nextGeneration},
        ${state.generation},
        ${state.lastAllocatedSequence},
        ${series.startingNumber},
        ${nextDocumentNumber},
        CURRENT_TIMESTAMP
      )
    `;

    const settingsRows = await tx.$queryRaw<Array<{ numberSeries: unknown }>>`
      SELECT "numberSeries"
      FROM "ShopSettings"
      WHERE shop = ${shop}
      LIMIT 1
    `;
    const current = await loadNumberSeriesForShop(shop);
    const nextSeries = {
      ...current,
      invoice: {
        ...current.invoice,
        nextSequence: start,
      },
    };
    if (settingsRows[0]) {
      await tx.$executeRaw`
        UPDATE "ShopSettings"
        SET "numberSeries" = ${JSON.stringify(nextSeries)}::jsonb,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE shop = ${shop}
      `;
    }
  }));

  const current = await loadNumberSeriesForShop(shop);
  await saveNumberSeriesForShop(shop, {
    ...current,
    invoice: {
      ...current.invoice,
      startingNumber: series.startingNumber,
      nextSequence: start,
    },
  });
  return evaluateInvoiceTestReset(shop);
}

export function invoiceResetFailedClosed(error: unknown): string {
  if (error instanceof RetryableDatabaseError) {
    return "Reset could not lock numbering. Try again.";
  }
  return error instanceof Error
    ? error.message
    : "Reset Test Numbering could not be completed.";
}

export function parseResetStartingSequence(entry: NumberSeriesEntry): number {
  return (
    parseNumberSeriesDigits(entry.startingNumber, {
      prefix: "",
      startingNumber: entry.startingNumber,
      suffix: "",
    })?.sequence ?? startingSequence(entry)
  );
}

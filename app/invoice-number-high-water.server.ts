import { randomUUID } from "node:crypto";

import prisma from "./db.server";
import { highestParsedInvoiceSequence } from "./invoice-number-high-water";
import type { NumberSeriesEntry } from "./number-series";

export type InvoiceNumberHistoryRecovery = {
  lastAllocatedSequence: number | null;
  incomplete: boolean;
  sources: {
    highWater: number | null;
    invoiceRecords: number | null;
    eventLogs: number | null;
    seriesNextSequence: number | null;
  };
  unparsedDocumentNumbers: string[];
};

function isMissingHighWaterTableError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /relation .*InvoiceNumberHighWater.* does not exist/i.test(message) ||
    /\b42P01\b/.test(message)
  );
}

function maxSequence(
  current: number | null,
  candidate: number | null | undefined,
): number | null {
  if (typeof candidate !== "number" || !Number.isFinite(candidate)) {
    return current;
  }
  const value = Math.floor(candidate);
  if (value < 0) return current;
  return current == null ? value : Math.max(current, value);
}

async function readHighWater(shop: string): Promise<number | null> {
  try {
    const rows = await prisma.$queryRaw<
      Array<{ lastAllocatedSequence: number | null }>
    >`
      SELECT "lastAllocatedSequence"
      FROM "InvoiceNumberHighWater"
      WHERE shop = ${shop}
      LIMIT 1
    `;
    return maxSequence(null, rows[0]?.lastAllocatedSequence ?? null);
  } catch (error) {
    if (isMissingHighWaterTableError(error)) return null;
    throw error;
  }
}

/**
 * Recover the highest previously used invoice sequence from durable and
 * historical sources. Missing event history is treated as incomplete, never as
 * proof that a number was unused.
 */
export async function recoverInvoiceNumberHistory(
  shop: string,
  entry: NumberSeriesEntry,
): Promise<InvoiceNumberHistoryRecovery> {
  const highWater =
    (entry.prefix ?? "") === "INV-" ? await readHighWater(shop) : null;

  const invoiceRows = await prisma.$queryRaw<
    Array<{ sequence: number | null; documentNumber: string | null }>
  >`
    SELECT sequence, "documentNumber"
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
  `;
  let invoiceRecords: number | null = null;
  const invoiceNumbers: string[] = [];
  const prefix = entry.prefix ?? "";
  const suffix = entry.suffix ?? "";
  for (const row of invoiceRows) {
    const documentNumber = row.documentNumber?.trim() || "";
    if (documentNumber) {
      if (prefix && !documentNumber.startsWith(prefix)) continue;
      if (suffix && !documentNumber.endsWith(suffix)) continue;
      invoiceNumbers.push(documentNumber);
    }
    invoiceRecords = maxSequence(invoiceRecords, row.sequence);
  }
  const parsedInvoiceNumbers = highestParsedInvoiceSequence(
    invoiceNumbers,
    entry,
  );
  invoiceRecords = maxSequence(invoiceRecords, parsedInvoiceNumbers.last);

  let eventLogs: number | null = null;
  let eventNumbers: string[] = [];
  try {
    const eventRows = await prisma.$queryRaw<
      Array<{ documentNumber: string | null }>
    >`
      SELECT DISTINCT "documentNumber"
      FROM "DocumentEventLog"
      WHERE shop = ${shop}
        AND "documentKind" = 'invoice'
        AND "documentNumber" IS NOT NULL
    `;
    eventNumbers = eventRows
      .map((row) => row.documentNumber?.trim() || "")
      .filter((documentNumber) => {
        if (!documentNumber) return false;
        if ((entry.prefix ?? "") && !documentNumber.startsWith(entry.prefix ?? "")) {
          return false;
        }
        if ((entry.suffix ?? "") && !documentNumber.endsWith(entry.suffix ?? "")) {
          return false;
        }
        return true;
      });
    eventLogs = highestParsedInvoiceSequence(eventNumbers, entry).last;
  } catch {
    eventLogs = null;
  }

  const seriesNext =
    typeof entry.nextSequence === "number" && Number.isFinite(entry.nextSequence)
      ? Math.floor(entry.nextSequence)
      : null;

  const lastAllocatedSequence = [
    highWater,
    invoiceRecords,
    eventLogs,
  ].reduce<number | null>((current, candidate) => maxSequence(current, candidate), null);

  const parsedEvents = highestParsedInvoiceSequence(eventNumbers, entry);
  const unparsedDocumentNumbers = [
    ...parsedInvoiceNumbers.unparsed,
    ...parsedEvents.unparsed,
  ];
  const deletedRecordsSuspected =
    invoiceRows.length === 0 && (eventNumbers.length > 0 || (highWater ?? 0) > 0);
  const incomplete =
    unparsedDocumentNumbers.length > 0 || deletedRecordsSuspected;

  return {
    lastAllocatedSequence,
    incomplete,
    sources: {
      highWater,
      invoiceRecords,
      eventLogs,
      seriesNextSequence: seriesNext,
    },
    unparsedDocumentNumbers,
  };
}

export async function persistInvoiceNumberHighWater(
  shop: string,
  lastAllocatedSequence: number,
): Promise<void> {
  const raised = Math.floor(lastAllocatedSequence);
  if (!Number.isFinite(raised) || raised < 0) return;

  try {
    await prisma.$executeRaw`
      INSERT INTO "InvoiceNumberHighWater" (
        id, shop, "lastAllocatedSequence", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${shop},
        ${raised},
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (shop) DO UPDATE
      SET
        "lastAllocatedSequence" = GREATEST(
          "InvoiceNumberHighWater"."lastAllocatedSequence",
          EXCLUDED."lastAllocatedSequence"
        ),
        "updatedAt" = CURRENT_TIMESTAMP
    `;
  } catch (error) {
    if (isMissingHighWaterTableError(error)) return;
    throw error;
  }
}

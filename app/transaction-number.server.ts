import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  formatNumberSeriesValue,
  parseNumberSeriesDigits,
  resolveNumberSeriesNextSequence,
  widenStartingNumberPad,
  type NumberSeriesEntry,
  type NumberSeriesModuleId,
} from "./number-series";
import { highestParsedInvoiceSequence } from "./invoice-number-high-water";
import {
  documentNumberLockKey,
  maxProtectedSequence,
  seriesKeyFromEntry,
  type DocumentNumberLifecycleStatus,
} from "./transaction-number";
import { RetryableDatabaseError } from "./db-retry.server";

type Tx = Prisma.TransactionClient;
type QueryClient = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw" | "$queryRawUnsafe">;

const DOCUMENT_TABLES: Record<
  NumberSeriesModuleId,
  { table: string; numberColumn: string; sequenceColumn: string }
> = {
  "sales-order": {
    table: `"SalesOrderDocumentNumber"`,
    numberColumn: `"documentNumber"`,
    sequenceColumn: "sequence",
  },
  invoice: {
    table: `"OrderInvoiceStatus"`,
    numberColumn: `"documentNumber"`,
    sequenceColumn: "sequence",
  },
  draft: {
    table: `"OrderInvoiceDraftStatus"`,
    numberColumn: `"documentNumber"`,
    sequenceColumn: "sequence",
  },
  return: {
    table: `"OrderReturnStatus"`,
    numberColumn: `"documentNumber"`,
    sequenceColumn: "sequence",
  },
  "credit-note": {
    table: `"OrderCreditNoteStatus"`,
    numberColumn: `"documentNumber"`,
    sequenceColumn: "sequence",
  },
  "packing-slip": {
    table: `"OrderPackingSlipStatus"`,
    numberColumn: `"documentNumber"`,
    sequenceColumn: "sequence",
  },
};

export type DocumentNumberFloor = {
  lastAllocatedSequence: number | null;
  incomplete: boolean;
  seriesKey: string;
};

function isMissingRelationError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /\b42P01\b/.test(message) || /does not exist/i.test(message);
}

async function readRows<T>(
  query: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await query();
  } catch (error) {
    if (isMissingRelationError(error)) return fallback;
    throw error;
  }
}

export async function recoverDocumentNumberFloor(
  shop: string,
  documentType: NumberSeriesModuleId,
  entry: NumberSeriesEntry,
  db: QueryClient = prisma,
): Promise<DocumentNumberFloor> {
  const seriesKey = seriesKeyFromEntry(entry);
  const table = DOCUMENT_TABLES[documentType];

  const highWaterRows = await readRows(
    () =>
      db.$queryRaw<Array<{ lastAllocatedSequence: number | null }>>`
        SELECT "lastAllocatedSequence"
        FROM "DocumentNumberHighWater"
        WHERE shop = ${shop}
          AND "documentType" = ${documentType}
          AND "seriesKey" = ${seriesKey}
        LIMIT 1
      `,
    [],
  );

  const reservationRows = await readRows(
    () =>
      db.$queryRaw<
        Array<{ sequence: number | null; documentNumber: string | null }>
      >`
        SELECT sequence, "documentNumber"
        FROM "DocumentNumberReservation"
        WHERE shop = ${shop}
          AND "documentType" = ${documentType}
      `,
    [],
  );

  const documentRows = await db.$queryRawUnsafe<
    Array<{ sequence: number | null; documentNumber: string | null }>
  >(
    `SELECT ${table.sequenceColumn} AS sequence, ${table.numberColumn} AS "documentNumber"
     FROM ${table.table}
     WHERE shop = $1`,
    shop,
  );

  let documentLast: number | null = null;
  const numbers: string[] = [];
  for (const row of [...documentRows, ...reservationRows]) {
    if (row.documentNumber) numbers.push(row.documentNumber);
    const parsed = row.documentNumber
      ? parseNumberSeriesDigits(row.documentNumber, entry)
      : null;
    if (parsed) {
      documentLast = maxProtectedSequence(documentLast, parsed.sequence);
    } else if (
      typeof row.sequence === "number" &&
      row.documentNumber &&
      row.documentNumber.startsWith(entry.prefix ?? "")
    ) {
      documentLast = maxProtectedSequence(documentLast, row.sequence);
    }
  }

  let eventLast: number | null = null;
  if (documentType === "invoice") {
    const eventRows = await readRows(
      () =>
        db.$queryRaw<Array<{ documentNumber: string | null }>>`
          SELECT DISTINCT "documentNumber"
          FROM "DocumentEventLog"
          WHERE shop = ${shop}
            AND "documentKind" = 'invoice'
            AND "documentNumber" IS NOT NULL
        `,
      [],
    );
    eventLast = highestParsedInvoiceSequence(
      eventRows.map((row) => row.documentNumber),
      entry,
    ).last;

    const legacyHighWater = await readRows(
      () =>
        db.$queryRaw<Array<{ lastAllocatedSequence: number | null }>>`
          SELECT "lastAllocatedSequence"
          FROM "InvoiceNumberHighWater"
          WHERE shop = ${shop}
          LIMIT 1
        `,
      [],
    );
    documentLast = maxProtectedSequence(
      documentLast,
      legacyHighWater[0]?.lastAllocatedSequence ?? null,
    );
  }

  const seriesLast =
    typeof entry.nextSequence === "number" && entry.nextSequence > 0
      ? Math.floor(entry.nextSequence) - 1
      : null;

  const parsed = highestParsedInvoiceSequence(numbers, entry);
  const lastAllocatedSequence = maxProtectedSequence(
    highWaterRows[0]?.lastAllocatedSequence ?? null,
    documentLast,
    parsed.last,
    eventLast,
    seriesLast,
  );

  return {
    lastAllocatedSequence,
    incomplete: parsed.unparsed.length > 0,
    seriesKey,
  };
}

export async function peekNextDocumentNumber(
  shop: string,
  documentType: NumberSeriesModuleId,
  entry: NumberSeriesEntry,
  db: QueryClient = prisma,
): Promise<{ sequence: number; documentNumber: string; lastAllocatedSequence: number | null }> {
  const floor = await recoverDocumentNumberFloor(shop, documentType, entry, db);
  const sequence = resolveNumberSeriesNextSequence(
    entry,
    floor.lastAllocatedSequence,
  );
  const digitWidth = Math.max(
    entry.startingNumber.replace(/\D/g, "").length,
    String(sequence).length,
    1,
  );
  const padded = {
    ...entry,
    startingNumber: widenStartingNumberPad(entry.startingNumber, digitWidth),
  };
  return {
    sequence,
    documentNumber: formatNumberSeriesValue(padded, sequence),
    lastAllocatedSequence: floor.lastAllocatedSequence,
  };
}

async function persistHighWater(
  tx: Tx,
  shop: string,
  documentType: NumberSeriesModuleId,
  seriesKey: string,
  sequence: number,
) {
  await tx.$executeRaw`
    INSERT INTO "DocumentNumberHighWater" (
      id, shop, "documentType", "seriesKey", "lastAllocatedSequence", "createdAt", "updatedAt"
    )
    VALUES (
      ${randomUUID()},
      ${shop},
      ${documentType},
      ${seriesKey},
      ${sequence},
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT ("shop", "documentType", "seriesKey") DO UPDATE
    SET
      "lastAllocatedSequence" = GREATEST(
        "DocumentNumberHighWater"."lastAllocatedSequence",
        EXCLUDED."lastAllocatedSequence"
      ),
      "updatedAt" = CURRENT_TIMESTAMP
  `;

  if (documentType === "invoice") {
    await tx.$executeRaw`
      INSERT INTO "InvoiceNumberHighWater" (
        id, shop, "lastAllocatedSequence", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${shop},
        ${sequence},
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
  }
}

export async function reserveDocumentNumber(
  tx: Tx,
  args: {
    shop: string;
    documentType: NumberSeriesModuleId;
    entry: NumberSeriesEntry;
    documentId?: string | null;
    orderGid?: string | null;
    manualNumber?: string | null;
    lifecycleStatus?: DocumentNumberLifecycleStatus;
  },
): Promise<{ sequence: number; documentNumber: string; seriesKey: string }> {
  const seriesKey = seriesKeyFromEntry(args.entry);
  const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
    SELECT pg_try_advisory_xact_lock(hashtext(${documentNumberLockKey(args.shop, args.documentType, seriesKey)})) AS locked
  `;
  if (!lockRows[0]?.locked) {
    throw new RetryableDatabaseError("advisory lock busy");
  }

  const floor = await recoverDocumentNumberFloor(
    args.shop,
    args.documentType,
    args.entry,
    tx,
  );

  let sequence: number;
  let documentNumber: string;
  if (args.manualNumber?.trim()) {
    documentNumber = args.manualNumber.trim();
    const parsed = parseNumberSeriesDigits(documentNumber, args.entry);
    sequence = parsed?.sequence ?? resolveNumberSeriesNextSequence(args.entry, floor.lastAllocatedSequence);
    const taken = await tx.$queryRaw<Array<{ documentNumber: string }>>`
      SELECT "documentNumber"
      FROM "DocumentNumberReservation"
      WHERE shop = ${args.shop}
        AND "documentType" = ${args.documentType}
        AND "documentNumber" = ${documentNumber}
      LIMIT 1
    `;
    if (taken[0]) {
      throw new Error(`Document number ${documentNumber} is already used`);
    }
    if (
      parsed &&
      floor.lastAllocatedSequence != null &&
      parsed.sequence <= floor.lastAllocatedSequence
    ) {
      throw new Error(`Document number ${documentNumber} is already used`);
    }
  } else {
    const next = await peekNextDocumentNumber(
      args.shop,
      args.documentType,
      args.entry,
      tx,
    );
    sequence = next.sequence;
    documentNumber = next.documentNumber;
  }

  await tx.$executeRaw`
    INSERT INTO "DocumentNumberReservation" (
      id, shop, "documentType", "seriesKey", sequence, "documentNumber",
      "documentId", "orderGid", "lifecycleStatus", "allocatedAt"
    )
    VALUES (
      ${randomUUID()},
      ${args.shop},
      ${args.documentType},
      ${seriesKey},
      ${sequence},
      ${documentNumber},
      ${args.documentId ?? null},
      ${args.orderGid ?? null},
      ${args.lifecycleStatus ?? "issued"},
      CURRENT_TIMESTAMP
    )
  `;
  await persistHighWater(tx, args.shop, args.documentType, seriesKey, sequence);
  return { sequence, documentNumber, seriesKey };
}

export async function markReservationLifecycle(
  shop: string,
  documentType: NumberSeriesModuleId,
  documentNumber: string,
  lifecycleStatus: DocumentNumberLifecycleStatus,
): Promise<void> {
  try {
    await prisma.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET "lifecycleStatus" = ${lifecycleStatus}
      WHERE shop = ${shop}
        AND "documentType" = ${documentType}
        AND "documentNumber" = ${documentNumber}
    `;
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
  }
}

export async function assertManualDocumentNumberAvailable(args: {
  shop: string;
  documentType: NumberSeriesModuleId;
  entry: NumberSeriesEntry;
  documentNumber: string;
  currentDocumentNumber?: string | null;
}): Promise<string | null> {
  const documentNumber = args.documentNumber.trim();
  if (!documentNumber) return "Document number is required";
  if (
    args.currentDocumentNumber &&
    args.currentDocumentNumber.trim() === documentNumber
  ) {
    return null;
  }

  const reserved = await readRows(
    () =>
      prisma.$queryRaw<Array<{ documentNumber: string }>>`
        SELECT "documentNumber"
        FROM "DocumentNumberReservation"
        WHERE shop = ${args.shop}
          AND "documentType" = ${args.documentType}
          AND "documentNumber" = ${documentNumber}
        LIMIT 1
      `,
    [],
  );
  if (reserved[0]) {
    return `Document number ${documentNumber} is already used`;
  }

  const table = DOCUMENT_TABLES[args.documentType];
  const existing = await prisma.$queryRawUnsafe<Array<{ documentNumber: string }>>(
    `SELECT ${table.numberColumn} AS "documentNumber"
     FROM ${table.table}
     WHERE shop = $1 AND ${table.numberColumn} = $2
     LIMIT 1`,
    args.shop,
    documentNumber,
  );
  if (existing[0]) {
    return `Document number ${documentNumber} is already used`;
  }

  const parsed = parseNumberSeriesDigits(documentNumber, args.entry);
  if (parsed) {
    const floor = await recoverDocumentNumberFloor(
      args.shop,
      args.documentType,
      args.entry,
    );
    if (
      floor.lastAllocatedSequence != null &&
      parsed.sequence <= floor.lastAllocatedSequence
    ) {
      return `Document number ${documentNumber} is already used`;
    }
  }
  return null;
}

export async function validateSeriesSettingsAgainstFloor(args: {
  shop: string;
  documentType: NumberSeriesModuleId;
  entry: NumberSeriesEntry;
}): Promise<string | null> {
  const floor = await recoverDocumentNumberFloor(
    args.shop,
    args.documentType,
    args.entry,
  );
  const requested =
    typeof args.entry.nextSequence === "number"
      ? Math.floor(args.entry.nextSequence)
      : Number.parseInt(args.entry.startingNumber, 10);
  if (!Number.isFinite(requested)) return null;
  if (floor.lastAllocatedSequence == null) return null;
  if (
    typeof args.entry.nextSequence === "number" &&
    args.entry.nextSequence <= floor.lastAllocatedSequence
  ) {
    return rejectMessage(args.entry, args.entry.nextSequence, floor.lastAllocatedSequence);
  }
  const startAt = Number.parseInt(args.entry.startingNumber, 10);
  if (
    Number.isFinite(startAt) &&
    startAt <= floor.lastAllocatedSequence &&
    typeof args.entry.nextSequence !== "number"
  ) {
    // Starting number may stay at the original series origin.
    return null;
  }
  return null;
}

function rejectMessage(
  entry: NumberSeriesEntry,
  requested: number,
  lastAllocated: number,
) {
  const used = formatNumberSeriesValue(entry, requested);
  const min = formatNumberSeriesValue(entry, lastAllocated + 1);
  return `${used} is already used. Enter ${min} or higher.`;
}

export async function recordExistingDocumentNumber(
  tx: Tx,
  args: {
    shop: string;
    documentType: NumberSeriesModuleId;
    entry: NumberSeriesEntry;
    sequence: number;
    documentNumber: string;
    documentId?: string | null;
    orderGid?: string | null;
    lifecycleStatus?: DocumentNumberLifecycleStatus;
  },
): Promise<void> {
  const seriesKey = seriesKeyFromEntry(args.entry);
  await tx.$executeRaw`
    INSERT INTO "DocumentNumberReservation" (
      id, shop, "documentType", "seriesKey", sequence, "documentNumber",
      "documentId", "orderGid", "lifecycleStatus", "allocatedAt"
    )
    VALUES (
      ${randomUUID()},
      ${args.shop},
      ${args.documentType},
      ${seriesKey},
      ${args.sequence},
      ${args.documentNumber},
      ${args.documentId ?? null},
      ${args.orderGid ?? null},
      ${args.lifecycleStatus ?? "issued"},
      CURRENT_TIMESTAMP
    )
    ON CONFLICT ("shop", "documentType", "documentNumber") DO NOTHING
  `;
  await persistHighWater(tx, args.shop, args.documentType, seriesKey, args.sequence);
}

export async function persistRecoveredDocumentFloor(
  shop: string,
  documentType: NumberSeriesModuleId,
  entry: NumberSeriesEntry,
): Promise<number | null> {
  const floor = await recoverDocumentNumberFloor(shop, documentType, entry);
  if (floor.lastAllocatedSequence == null) return null;
  await prisma.$transaction(async (tx) => {
    await persistHighWater(
      tx,
      shop,
      documentType,
      floor.seriesKey,
      floor.lastAllocatedSequence!,
    );
  });
  return floor.lastAllocatedSequence;
}

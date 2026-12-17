import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  formatNumberSeriesValue,
  normalizeNumberSeries,
  parseNumberSeriesDigits,
  resolveNumberSeriesNextSequence,
  widenStartingNumberPad,
  type NumberSeriesEntry,
  type NumberSeriesMap,
  type NumberSeriesModuleId,
} from "./number-series";
import { highestParsedInvoiceSequence } from "./invoice-number-high-water";
import {
  defaultNextSequence,
  DOCUMENT_NUMBER_TYPES,
  documentNumberLockKey,
  isAdvancedSequenceFloor,
  isClaimedDocumentNumberStatus,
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

async function readStoredSeriesEntry(
  shop: string,
  documentType: NumberSeriesModuleId,
  db: QueryClient,
): Promise<NumberSeriesEntry | null> {
  const rows = await readRows(
    () =>
      db.$queryRaw<Array<{ numberSeries: unknown }>>`
        SELECT "numberSeries"
        FROM "ShopSettings"
        WHERE shop = ${shop}
        LIMIT 1
      `,
    [],
  );
  if (!rows[0]) return null;
  return normalizeNumberSeries(rows[0].numberSeries)[documentType];
}

function mergeSeriesEntry(
  passed: NumberSeriesEntry,
  stored: NumberSeriesEntry | null,
): NumberSeriesEntry {
  if (!stored) return passed;
  const seriesChanged =
    (passed.prefix ?? "") !== (stored.prefix ?? "") ||
    (passed.suffix ?? "") !== (stored.suffix ?? "");
  return {
    prefix: passed.prefix ?? stored.prefix,
    startingNumber: passed.startingNumber || stored.startingNumber,
    suffix: passed.suffix ?? stored.suffix ?? "",
    entryMode: passed.entryMode ?? stored.entryMode,
    // Never carry the previous prefix's nextSequence into a different series.
    nextSequence: seriesChanged
      ? typeof passed.nextSequence === "number"
        ? passed.nextSequence
        : undefined
      : typeof passed.nextSequence === "number"
        ? passed.nextSequence
        : stored.nextSequence,
  };
}

export async function acquireDocumentNumberLock(
  tx: Tx,
  shop: string,
  documentType: NumberSeriesModuleId,
  seriesKey: string,
): Promise<void> {
  const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
    SELECT pg_try_advisory_xact_lock(hashtext(${documentNumberLockKey(shop, documentType, seriesKey)})) AS locked
  `;
  if (!lockRows[0]?.locked) {
    throw new RetryableDatabaseError("advisory lock busy");
  }
}

export type DocumentNumberSeriesState = {
  generation: number;
  lastAllocatedSequence: number | null;
  activeLastAllocatedSequence: number | null;
};

function isMissingColumnError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /\b42703\b/.test(message) || /column .* does not exist/i.test(message);
}

export async function readDocumentNumberSeriesState(
  shop: string,
  documentType: NumberSeriesModuleId,
  seriesKey: string,
  db: QueryClient = prisma,
): Promise<DocumentNumberSeriesState> {
  try {
    const rows = await db.$queryRaw<
      Array<{
        generation: number | null;
        lastAllocatedSequence: number | null;
        activeLastAllocatedSequence: number | null;
      }>
    >`
      SELECT generation, "lastAllocatedSequence", "activeLastAllocatedSequence"
      FROM "DocumentNumberHighWater"
      WHERE shop = ${shop}
        AND "documentType" = ${documentType}
        AND "seriesKey" = ${seriesKey}
      LIMIT 1
    `;
    const generation =
      typeof rows[0]?.generation === "number" && rows[0].generation > 0
        ? Math.floor(rows[0].generation)
        : 1;
    return {
      generation,
      lastAllocatedSequence: rows[0]?.lastAllocatedSequence ?? null,
      activeLastAllocatedSequence:
        rows[0]?.activeLastAllocatedSequence ??
        (generation === 1 ? rows[0]?.lastAllocatedSequence ?? null : null),
    };
  } catch (error) {
    if (isMissingRelationError(error) || isMissingColumnError(error)) {
      const rows = await readRows(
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
      return {
        generation: 1,
        lastAllocatedSequence: rows[0]?.lastAllocatedSequence ?? null,
        activeLastAllocatedSequence: rows[0]?.lastAllocatedSequence ?? null,
      };
    }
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
  const seriesState = await readDocumentNumberSeriesState(
    shop,
    documentType,
    seriesKey,
    db,
  );
  let numberingMode: "live" | "test" = "live";
  if (documentType === "invoice") {
    try {
      const { getInvoiceNumberingMode } = await import(
        "./invoice-numbering-mode.server"
      );
      numberingMode = await getInvoiceNumberingMode(shop);
    } catch {
      numberingMode = seriesState.generation > 1 ? "test" : "live";
    }
  }
  // TEST mode uses the isolated active floor. LIVE mode always uses the
  // permanent live high-water — even after a sealed test generation exists.
  const isolatedGeneration =
    documentType === "invoice"
      ? numberingMode === "test"
      : seriesState.generation > 1;

  const highWaterRows = isolatedGeneration
    ? [{ lastAllocatedSequence: seriesState.activeLastAllocatedSequence }]
    : [{ lastAllocatedSequence: seriesState.lastAllocatedSequence }];

  const reservationRows = await readRows(
    () =>
      isolatedGeneration
        ? db.$queryRaw<
            Array<{ sequence: number | null; documentNumber: string | null }>
          >`
            SELECT sequence, "documentNumber"
            FROM "DocumentNumberReservation"
            WHERE shop = ${shop}
              AND "documentType" = ${documentType}
              AND "seriesKey" = ${seriesKey}
              AND generation = ${seriesState.generation}
              AND COALESCE("numberingScope", 'live') = 'test'
          `
        : documentType === "invoice"
          ? db.$queryRaw<
              Array<{ sequence: number | null; documentNumber: string | null }>
            >`
              SELECT sequence, "documentNumber"
              FROM "DocumentNumberReservation"
              WHERE shop = ${shop}
                AND "documentType" = ${documentType}
                AND COALESCE("numberingScope", 'live') = 'live'
            `
          : db.$queryRaw<
              Array<{ sequence: number | null; documentNumber: string | null }>
            >`
              SELECT sequence, "documentNumber"
              FROM "DocumentNumberReservation"
              WHERE shop = ${shop}
                AND "documentType" = ${documentType}
            `,
    [],
  );

  // Sealed live/historical documents must not raise an isolated test-scope floor.
  // Current-scope allocations are tracked via activeLastAllocated + generation
  // reservations (+ post-reset events for invoices below).
  const documentRows = isolatedGeneration
    ? []
    : documentType === "invoice"
      ? await db.$queryRawUnsafe<
          Array<{ sequence: number | null; documentNumber: string | null }>
        >(
          `SELECT ${table.sequenceColumn} AS sequence, ${table.numberColumn} AS "documentNumber"
     FROM ${table.table}
     WHERE shop = $1
       AND COALESCE("numberingScope", 'live') = 'live'`,
          shop,
        )
      : await db.$queryRawUnsafe<
          Array<{ sequence: number | null; documentNumber: string | null }>
        >(
          `SELECT ${table.sequenceColumn} AS sequence, ${table.numberColumn} AS "documentNumber"
     FROM ${table.table}
     WHERE shop = $1`,
          shop,
        );

  let documentLast: number | null = null;
  const numbers: string[] = [];
  const prefix = entry.prefix ?? "";
  const suffix = entry.suffix ?? "";
  for (const row of [...documentRows, ...reservationRows]) {
    if (!row.documentNumber) continue;
    if (prefix && !row.documentNumber.startsWith(prefix)) continue;
    if (suffix && !row.documentNumber.endsWith(suffix)) continue;
    numbers.push(row.documentNumber);
    const parsed = parseNumberSeriesDigits(row.documentNumber, entry);
    if (parsed) {
      documentLast = maxProtectedSequence(documentLast, parsed.sequence);
    } else if (typeof row.sequence === "number") {
      documentLast = maxProtectedSequence(documentLast, row.sequence);
    }
  }

  let eventLast: number | null = null;
  if (documentType === "invoice") {
    const resetRows = isolatedGeneration
      ? await readRows(
          () =>
            db.$queryRaw<Array<{ createdAt: Date }>>`
              SELECT "createdAt"
              FROM "DocumentNumberResetEvent"
              WHERE shop = ${shop}
                AND "documentType" = 'invoice'
                AND "seriesKey" = ${seriesKey}
              ORDER BY "createdAt" DESC
              LIMIT 1
            `,
          [],
        )
      : [];
    const resetAt = resetRows[0]?.createdAt ?? null;
    // Live mode with a sealed test generation must not let test event log
    // numbers raise the protected live floor.
    const skipBroadLiveEventScan =
      !isolatedGeneration && seriesState.generation > 1;
    const eventRows = skipBroadLiveEventScan
      ? []
      : await readRows(
          () =>
            resetAt
              ? db.$queryRaw<Array<{ documentNumber: string | null }>>`
              SELECT DISTINCT "documentNumber"
              FROM "DocumentEventLog"
              WHERE shop = ${shop}
                AND "documentKind" = 'invoice'
                AND "documentNumber" IS NOT NULL
                AND "createdAt" >= ${resetAt}
            `
              : db.$queryRaw<Array<{ documentNumber: string | null }>>`
              SELECT DISTINCT "documentNumber"
              FROM "DocumentEventLog"
              WHERE shop = ${shop}
                AND "documentKind" = 'invoice'
                AND "documentNumber" IS NOT NULL
            `,
          [],
        );
    eventLast = highestParsedInvoiceSequence(
      eventRows
        .map((row) => row.documentNumber)
        .filter((documentNumber) => {
          const value = documentNumber?.trim() || "";
          if (!value) return false;
          if (prefix && !value.startsWith(prefix)) return false;
          if (suffix && !value.endsWith(suffix)) return false;
          return true;
        }),
      entry,
    ).last;

    if ((entry.prefix ?? "") === "INV-" && !isolatedGeneration) {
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
  }

  const parsed = highestParsedInvoiceSequence(numbers, entry);
  const lastAllocatedSequence = maxProtectedSequence(
    highWaterRows[0]?.lastAllocatedSequence ?? null,
    documentLast,
    parsed.last,
    eventLast,
  );

  return {
    lastAllocatedSequence,
    incomplete: parsed.unparsed.length > 0,
    seriesKey,
  };
}

async function findReclaimableInvoiceTailSequence(
  shop: string,
  entry: NumberSeriesEntry,
  historicalLast: number | null,
  db: QueryClient,
): Promise<number | null> {
  if (historicalLast == null) return null;
  if (
    isAdvancedSequenceFloor(
      entry.nextSequence,
      entry.startingNumber,
      historicalLast,
    )
  ) {
    return null;
  }

  const seriesKey = seriesKeyFromEntry(entry);
  const seriesState = await readDocumentNumberSeriesState(
    shop,
    "invoice",
    seriesKey,
    db,
  );
  const latest = await readRows(
    () =>
      db.$queryRaw<
        Array<{
          sequence: number;
          documentNumber: string;
          lifecycleStatus: string;
        }>
      >`
        SELECT sequence, "documentNumber", "lifecycleStatus"
        FROM "DocumentNumberReservation"
        WHERE shop = ${shop}
          AND "documentType" = 'invoice'
          AND "seriesKey" = ${seriesKey}
          AND sequence = ${historicalLast}
          AND generation = ${seriesState.generation}
        ORDER BY "allocatedAt" DESC
        LIMIT 1
      `,
    [],
  );
  if (!latest[0] || latest[0].lifecycleStatus !== "released") return null;
  const released = latest;

  const claimed = await readRows(
    () =>
      db.$queryRaw<Array<{ id: string; lifecycleStatus: string }>>`
        SELECT id, "lifecycleStatus"
        FROM "DocumentNumberReservation"
        WHERE shop = ${shop}
          AND "documentType" = 'invoice'
          AND "documentNumber" = ${released[0]!.documentNumber}
      `,
    [],
  );
  if (claimed.some((row) => isClaimedDocumentNumberStatus(row.lifecycleStatus))) {
    return null;
  }

  const live = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
      AND "documentNumber" = ${released[0]!.documentNumber}
    LIMIT 1
  `;
  if (live[0]) return null;
  return released[0].sequence;
}

function formatAllocatedNumber(entry: NumberSeriesEntry, sequence: number) {
  const digitWidth = Math.max(
    entry.startingNumber.replace(/\D/g, "").length,
    String(sequence).length,
    1,
  );
  const padded = {
    ...entry,
    startingNumber: widenStartingNumberPad(entry.startingNumber, digitWidth),
  };
  return formatNumberSeriesValue(padded, sequence);
}

export async function peekNextDocumentNumber(
  shop: string,
  documentType: NumberSeriesModuleId,
  entry: NumberSeriesEntry,
  db: QueryClient = prisma,
): Promise<{ sequence: number; documentNumber: string; lastAllocatedSequence: number | null }> {
  const resolved = mergeSeriesEntry(
    entry,
    await readStoredSeriesEntry(shop, documentType, db),
  );
  const floor = await recoverDocumentNumberFloor(shop, documentType, resolved, db);
  const reclaimable =
    documentType === "invoice"
      ? await findReclaimableInvoiceTailSequence(
          shop,
          resolved,
          floor.lastAllocatedSequence,
          db,
        )
      : null;
  const sequence =
    reclaimable ??
    resolveNumberSeriesNextSequence(resolved, floor.lastAllocatedSequence);
  return {
    sequence,
    documentNumber: formatAllocatedNumber(resolved, sequence),
    lastAllocatedSequence: floor.lastAllocatedSequence,
  };
}

/** Live settings peek for the submitted (possibly unsaved) series map. */
export async function peekNumberSeriesSettingsState(
  shop: string,
  numberSeries: NumberSeriesMap,
): Promise<{
  lastAllocatedByModule: Record<NumberSeriesModuleId, number | null>;
  nextPreviewByModule: Record<NumberSeriesModuleId, string>;
  reclaimableInvoiceSequence: number | null;
}> {
  const lastAllocatedByModule = {} as Record<
    NumberSeriesModuleId,
    number | null
  >;
  const nextPreviewByModule = {} as Record<NumberSeriesModuleId, string>;
  for (const moduleId of DOCUMENT_NUMBER_TYPES) {
    const peeked = await peekNextDocumentNumber(
      shop,
      moduleId,
      numberSeries[moduleId],
    );
    lastAllocatedByModule[moduleId] = peeked.lastAllocatedSequence;
    nextPreviewByModule[moduleId] = peeked.documentNumber;
  }
  return {
    lastAllocatedByModule,
    nextPreviewByModule,
    reclaimableInvoiceSequence: await getReclaimableInvoiceTailSequence(
      shop,
      numberSeries.invoice,
    ),
  };
}

export async function getReclaimableInvoiceTailSequence(
  shop: string,
  entry?: NumberSeriesEntry,
): Promise<number | null> {
  const stored = await readStoredSeriesEntry(shop, "invoice", prisma);
  const resolved = mergeSeriesEntry(
    entry ?? stored ?? { prefix: "INV-", startingNumber: "0001", suffix: "" },
    stored,
  );
  const floor = await recoverDocumentNumberFloor(shop, "invoice", resolved);
  return findReclaimableInvoiceTailSequence(
    shop,
    resolved,
    floor.lastAllocatedSequence,
    prisma,
  );
}

async function persistHighWater(
  tx: Tx,
  shop: string,
  documentType: NumberSeriesModuleId,
  seriesKey: string,
  sequence: number,
) {
  const state = await readDocumentNumberSeriesState(
    shop,
    documentType,
    seriesKey,
    tx,
  );
  let invoiceMode: "live" | "test" = "live";
  if (documentType === "invoice") {
    try {
      const { getInvoiceNumberingMode } = await import(
        "./invoice-numbering-mode.server"
      );
      invoiceMode = await getInvoiceNumberingMode(shop);
    } catch {
      invoiceMode = state.generation > 1 ? "test" : "live";
    }
  }
  const testScopedInvoice = documentType === "invoice" && invoiceMode === "test";

  if (testScopedInvoice) {
    // Test allocations advance only the isolated active floor — never the
    // permanent live high-water or legacy InvoiceNumberHighWater.
    await tx.$executeRaw`
      INSERT INTO "DocumentNumberHighWater" (
        id, shop, "documentType", "seriesKey", "lastAllocatedSequence",
        generation, "activeLastAllocatedSequence", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${shop},
        ${documentType},
        ${seriesKey},
        ${state.lastAllocatedSequence ?? 0},
        ${state.generation},
        ${sequence},
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT ("shop", "documentType", "seriesKey") DO UPDATE
      SET
        "activeLastAllocatedSequence" = GREATEST(
          COALESCE("DocumentNumberHighWater"."activeLastAllocatedSequence", 0),
          EXCLUDED."activeLastAllocatedSequence"
        ),
        "updatedAt" = CURRENT_TIMESTAMP
    `;
    return;
  }

  await tx.$executeRaw`
    INSERT INTO "DocumentNumberHighWater" (
      id, shop, "documentType", "seriesKey", "lastAllocatedSequence",
      generation, "activeLastAllocatedSequence", "createdAt", "updatedAt"
    )
    VALUES (
      ${randomUUID()},
      ${shop},
      ${documentType},
      ${seriesKey},
      ${sequence},
      ${state.generation},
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
      "activeLastAllocatedSequence" = GREATEST(
        COALESCE("DocumentNumberHighWater"."activeLastAllocatedSequence", 0),
        EXCLUDED."activeLastAllocatedSequence"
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

async function claimedNumberExists(
  db: QueryClient,
  shop: string,
  documentType: NumberSeriesModuleId,
  documentNumber: string,
  numberingScope: "live" | "test" = "live",
): Promise<boolean> {
  const reserved = await readRows(
    () =>
      documentType === "invoice"
        ? db.$queryRaw<Array<{ lifecycleStatus: string }>>`
            SELECT "lifecycleStatus"
            FROM "DocumentNumberReservation"
            WHERE shop = ${shop}
              AND "documentType" = ${documentType}
              AND "documentNumber" = ${documentNumber}
              AND COALESCE("numberingScope", 'live') = ${numberingScope}
          `
        : db.$queryRaw<Array<{ lifecycleStatus: string }>>`
            SELECT "lifecycleStatus"
            FROM "DocumentNumberReservation"
            WHERE shop = ${shop}
              AND "documentType" = ${documentType}
              AND "documentNumber" = ${documentNumber}
          `,
    [],
  );
  if (reserved.some((row) => isClaimedDocumentNumberStatus(row.lifecycleStatus))) {
    return true;
  }

  const table = DOCUMENT_TABLES[documentType];
  if (documentType === "invoice") {
    const existing = await db.$queryRawUnsafe<Array<{ documentNumber: string }>>(
      `SELECT ${table.numberColumn} AS "documentNumber"
       FROM ${table.table}
       WHERE shop = $1
         AND ${table.numberColumn} = $2
         AND COALESCE("numberingScope", 'live') = $3
       LIMIT 1`,
      shop,
      documentNumber,
      numberingScope,
    );
    return Boolean(existing[0]);
  }
  const existing = await db.$queryRawUnsafe<Array<{ documentNumber: string }>>(
    `SELECT ${table.numberColumn} AS "documentNumber"
     FROM ${table.table}
     WHERE shop = $1 AND ${table.numberColumn} = $2
     LIMIT 1`,
    shop,
    documentNumber,
  );
  return Boolean(existing[0]);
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
  const resolved = mergeSeriesEntry(
    args.entry,
    await readStoredSeriesEntry(args.shop, args.documentType, tx),
  );
  const seriesKey = seriesKeyFromEntry(resolved);
  await acquireDocumentNumberLock(tx, args.shop, args.documentType, seriesKey);

  const floor = await recoverDocumentNumberFloor(
    args.shop,
    args.documentType,
    resolved,
    tx,
  );
  const reclaimable =
    args.documentType === "invoice"
      ? await findReclaimableInvoiceTailSequence(
          args.shop,
          resolved,
          floor.lastAllocatedSequence,
          tx,
        )
      : null;

  let numberingScope: "live" | "test" = "live";
  if (args.documentType === "invoice") {
    try {
      const { getInvoiceNumberingMode, numberingScopeForMode } = await import(
        "./invoice-numbering-mode.server"
      );
      numberingScope = numberingScopeForMode(
        await getInvoiceNumberingMode(args.shop),
      );
    } catch {
      numberingScope = "live";
    }
  }

  let sequence: number;
  let documentNumber: string;
  if (args.manualNumber?.trim()) {
    documentNumber = args.manualNumber.trim();
    const parsed = parseNumberSeriesDigits(documentNumber, resolved);
    sequence =
      parsed?.sequence ??
      resolveNumberSeriesNextSequence(resolved, floor.lastAllocatedSequence);
    const allowedTail =
      reclaimable != null && parsed?.sequence === reclaimable;
    if (
      await claimedNumberExists(
        tx,
        args.shop,
        args.documentType,
        documentNumber,
        numberingScope,
      )
    ) {
      throw new Error(`Document number ${documentNumber} is already used`);
    }
    if (
      parsed &&
      floor.lastAllocatedSequence != null &&
      parsed.sequence <= floor.lastAllocatedSequence &&
      !allowedTail
    ) {
      throw new Error(`Document number ${documentNumber} is already used`);
    }
  } else {
    const next = await peekNextDocumentNumber(
      args.shop,
      args.documentType,
      resolved,
      tx,
    );
    sequence = next.sequence;
    documentNumber = next.documentNumber;
    if (
      await claimedNumberExists(
        tx,
        args.shop,
        args.documentType,
        documentNumber,
        numberingScope,
      )
    ) {
      throw new Error(`Document number ${documentNumber} is already used`);
    }
  }

  const generationState = await readDocumentNumberSeriesState(
    args.shop,
    args.documentType,
    seriesKey,
    tx,
  );
  await tx.$executeRaw`
    INSERT INTO "DocumentNumberReservation" (
      id, shop, "documentType", "seriesKey", sequence, "documentNumber",
      "documentId", "orderGid", "lifecycleStatus", generation, "numberingScope",
      "allocatedAt"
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
      ${generationState.generation},
      ${numberingScope},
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
  documentId?: string | null,
): Promise<void> {
  try {
    if (documentId) {
      await prisma.$executeRaw`
        UPDATE "DocumentNumberReservation"
        SET "lifecycleStatus" = ${lifecycleStatus}
        WHERE shop = ${shop}
          AND "documentType" = ${documentType}
          AND "documentId" = ${documentId}
      `;
      return;
    }
    await prisma.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET "lifecycleStatus" = ${lifecycleStatus}
      WHERE shop = ${shop}
        AND "documentType" = ${documentType}
        AND "documentNumber" = ${documentNumber}
        AND "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released')
    `;
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
  }
}

export async function releaseEligibleInvoiceTail(
  tx: Tx,
  args: {
    shop: string;
    invoiceId: string;
    documentNumber: string | null;
    sequence: number | null;
    bulk: boolean;
    eligibleForReuse: boolean;
  },
): Promise<boolean> {
  if (args.bulk) return false;
  if (!args.eligibleForReuse) return false;
  if (!args.documentNumber || args.sequence == null) return false;

  const reservation = await tx.$queryRaw<
    Array<{ id: string; seriesKey: string; sequence: number; generation: number | null }>
  >`
    SELECT id, "seriesKey", sequence, generation
    FROM "DocumentNumberReservation"
    WHERE shop = ${args.shop}
      AND "documentType" = 'invoice'
      AND (
        "documentId" = ${args.invoiceId}
        OR "documentNumber" = ${args.documentNumber}
      )
    ORDER BY "allocatedAt" DESC
    LIMIT 1
  `;
  const seriesKey =
    reservation[0]?.seriesKey ??
    seriesKeyFromEntry(
      (await readStoredSeriesEntry(args.shop, "invoice", tx)) ?? {
        prefix: "INV-",
        startingNumber: "0001",
        suffix: "",
      },
    );
  await acquireDocumentNumberLock(tx, args.shop, "invoice", seriesKey);

  const dbEntry = await readStoredSeriesEntry(args.shop, "invoice", tx);
  const stored = {
    prefix: seriesKey.split("\u001f")[0] ?? dbEntry?.prefix ?? "INV-",
    startingNumber: dbEntry?.startingNumber ?? "0001",
    suffix: seriesKey.split("\u001f")[1] ?? dbEntry?.suffix ?? "",
    entryMode: dbEntry?.entryMode,
    nextSequence: dbEntry?.nextSequence,
  };
  const floor = await recoverDocumentNumberFloor(args.shop, "invoice", stored, tx);
  if (floor.lastAllocatedSequence == null) return false;
  if (args.sequence !== floor.lastAllocatedSequence) return false;
  if (
    isAdvancedSequenceFloor(
      stored.nextSequence,
      stored.startingNumber,
      floor.lastAllocatedSequence,
    )
  ) {
    return false;
  }

  const seriesState = await readDocumentNumberSeriesState(
    args.shop,
    "invoice",
    seriesKey,
    tx,
  );
  const reservationGeneration = reservation[0]?.generation ?? 1;
  if (reservationGeneration !== seriesState.generation) return false;

  const higher = await tx.$queryRaw<Array<{ sequence: number }>>`
    SELECT sequence
    FROM "DocumentNumberReservation"
    WHERE shop = ${args.shop}
      AND "documentType" = 'invoice'
      AND "seriesKey" = ${seriesKey}
      AND generation = ${seriesState.generation}
      AND sequence > ${args.sequence}
    LIMIT 1
  `;
  if (higher[0]) return false;

  await tx.$executeRaw`
    UPDATE "DocumentNumberReservation"
    SET "lifecycleStatus" = 'released'
    WHERE shop = ${args.shop}
      AND "documentType" = 'invoice'
      AND "documentNumber" = ${args.documentNumber}
      AND generation = ${seriesState.generation}
      AND "lifecycleStatus" = 'deleted'
      AND (
        "documentId" = ${args.invoiceId}
        OR "documentId" IS NULL
      )
  `;
  return true;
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

  if (await claimedNumberExists(prisma, args.shop, args.documentType, documentNumber)) {
    return `Document number ${documentNumber} is already used`;
  }

  const parsed = parseNumberSeriesDigits(documentNumber, args.entry);
  if (parsed) {
    const floor = await recoverDocumentNumberFloor(
      args.shop,
      args.documentType,
      args.entry,
    );
    const reclaimable =
      args.documentType === "invoice"
        ? await findReclaimableInvoiceTailSequence(
            args.shop,
            args.entry,
            floor.lastAllocatedSequence,
            prisma,
          )
        : null;
    if (
      floor.lastAllocatedSequence != null &&
      parsed.sequence <= floor.lastAllocatedSequence &&
      parsed.sequence !== reclaimable
    ) {
      return `Document number ${documentNumber} is a protected historical number`;
    }
  }
  return null;
}

export async function validateSeriesSettingsAgainstFloor(args: {
  shop: string;
  documentType: NumberSeriesModuleId;
  entry: NumberSeriesEntry;
}): Promise<string | null> {
  const stored = await readStoredSeriesEntry(args.shop, args.documentType, prisma);
  const entry = mergeSeriesEntry(args.entry, stored);
  const requested =
    typeof entry.nextSequence === "number"
      ? Math.floor(entry.nextSequence)
      : Number.parseInt(entry.startingNumber, 10);
  if (!Number.isFinite(requested) || requested < 0) {
    return "Invalid number";
  }

  const floor = await recoverDocumentNumberFloor(
    args.shop,
    args.documentType,
    entry,
  );
  if (floor.lastAllocatedSequence == null) return null;

  const reclaimable =
    args.documentType === "invoice"
      ? await findReclaimableInvoiceTailSequence(
          args.shop,
          entry,
          floor.lastAllocatedSequence,
          prisma,
        )
      : null;
  const defaultNext = defaultNextSequence(
    entry.startingNumber,
    floor.lastAllocatedSequence,
  );
  const documentNumber = formatAllocatedNumber(entry, requested);

  if (typeof entry.nextSequence === "number") {
    if (requested === reclaimable) return null;
    if (await claimedNumberExists(prisma, args.shop, args.documentType, documentNumber)) {
      return `${documentNumber} is already used`;
    }
    if (requested < defaultNext) {
      if (requested <= floor.lastAllocatedSequence) {
        return `${documentNumber} is a protected historical number. Enter ${formatAllocatedNumber(entry, reclaimable ?? defaultNext)} or higher.`;
      }
      return `${documentNumber} is below the allowed sequence floor. Enter ${formatAllocatedNumber(entry, reclaimable ?? defaultNext)} or higher.`;
    }
  }

  const startAt = Number.parseInt(entry.startingNumber, 10);
  if (
    Number.isFinite(startAt) &&
    startAt <= floor.lastAllocatedSequence &&
    typeof entry.nextSequence !== "number"
  ) {
    return null;
  }
  return null;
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
  const claimed = await readRows(
    () =>
      tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "DocumentNumberReservation"
        WHERE shop = ${args.shop}
          AND "documentType" = ${args.documentType}
          AND "documentNumber" = ${args.documentNumber}
          AND "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released')
        LIMIT 1
      `,
    [],
  );
  if (!claimed[0]) {
    const generationState = await readDocumentNumberSeriesState(
      args.shop,
      args.documentType,
      seriesKey,
      tx,
    );
    await tx.$executeRaw`
      INSERT INTO "DocumentNumberReservation" (
        id, shop, "documentType", "seriesKey", sequence, "documentNumber",
        "documentId", "orderGid", "lifecycleStatus", generation, "allocatedAt"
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
        ${generationState.generation},
        CURRENT_TIMESTAMP
      )
    `;
  }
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

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  normalizeNumberSeriesEntry,
  parseNumberSeriesDigits,
  widenStartingNumberPad,
  type NumberSeriesEntry,
} from "./number-series";
import {
  loadNumberSeriesEntryForShop,
  loadNumberSeriesForShop,
  raiseNumberSeriesNextSequence,
  saveNumberSeriesForShop,
} from "./shop-settings.server";
import { unmarkOrdersDraft } from "./order-invoice-draft-status.server";
import {
  persistInvoiceNumberHighWater,
  recoverInvoiceNumberHistory,
} from "./invoice-number-high-water.server";
import { seriesKeyFromEntry } from "./transaction-number";
import {
  acquireDocumentNumberLock,
  assertManualDocumentNumberAvailable,
  peekNextDocumentNumber,
  persistRecoveredDocumentFloor,
  recordExistingDocumentNumber,
  reserveDocumentNumber,
} from "./transaction-number.server";
import {
  RetryableDatabaseError,
  isRetryableDatabaseError,
  withBoundedDatabaseRetry,
} from "./db-retry.server";
import {
  canIssueReplacementInvoice,
  deleteInvoicesForOrders,
  evaluateInvoiceNumberChange,
  ISSUED_INVOICE_DELETE_BLOCKED,
  loadInvoicesForOrder,
  markInvoiceCredited,
  orderHasDeletedInvoiceHistory,
  pickCurrentInvoice,
  pickInvoiceForLegacyLink,
  type InvoiceActionResult,
  type InvoiceLifecycleRow,
} from "./invoice-lifecycle.server";

type OrderGidRow = { orderGid: string };
type OrderInvoiceNumberRow = {
  id?: string;
  orderGid: string;
  invoicedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  documentNumber: string | null;
  sequence: number | null;
  customerNote: string | null;
  terms: string | null;
  voidedAt: Date | null;
  archivedAt?: Date | null;
  replacesInvoiceId?: string | null;
  lifecycleStatus?: string | null;
  numberingScope?: string | null;
};

export type InvoicedOrderMeta = {
  id?: string;
  invoicedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  documentNumber: string | null;
  sequence: number | null;
  customerNote: string | null;
  terms: string | null;
  voidedAt: Date | null;
  archivedAt?: Date | null;
  replacesInvoiceId?: string | null;
  lifecycleStatus?: string | null;
  numberingScope?: string | null;
};

function mapInvoicedMetaRow(row: OrderInvoiceNumberRow): InvoicedOrderMeta {
  return {
    id: row.id,
    invoicedAt: row.invoicedAt,
    createdAt: row.createdAt ?? row.invoicedAt,
    updatedAt: row.updatedAt ?? row.invoicedAt,
    documentNumber: row.documentNumber,
    sequence: row.sequence,
    customerNote: row.customerNote,
    terms: row.terms,
    voidedAt: row.voidedAt ?? null,
    archivedAt: row.archivedAt ?? null,
    replacesInvoiceId: row.replacesInvoiceId ?? null,
    lifecycleStatus: row.lifecycleStatus ?? (row.voidedAt ? "voided" : "issued"),
    numberingScope: row.numberingScope ?? "live",
  };
}

function pickMetaRow(rows: OrderInvoiceNumberRow[]): OrderInvoiceNumberRow | null {
  const lifecycleRows = rows.map((row) => ({
    id: row.id ?? "",
    shop: "",
    orderGid: row.orderGid,
    documentNumber: row.documentNumber,
    sequence: row.sequence,
    invoicedAt: row.invoicedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    customerNote: row.customerNote,
    terms: row.terms,
    voidedAt: row.voidedAt,
    archivedAt: row.archivedAt ?? null,
    replacesInvoiceId: row.replacesInvoiceId ?? null,
    correctionReason: null,
    lifecycleStatus: row.lifecycleStatus ?? (row.voidedAt ? "voided" : "issued"),
  })) satisfies InvoiceLifecycleRow[];
  const picked = pickCurrentInvoice(lifecycleRows);
  if (!picked) return null;
  return rows.find((row) => (row.id ?? "") === picked.id) ?? rows[0] ?? null;
}

function isMissingVoidedAtColumnError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /column .*voidedAt.* does not exist/i.test(message) ||
    /\b42703\b/.test(message)
  );
}

function hasInvoiceDelegate() {
  return typeof (prisma as { orderInvoiceStatus?: unknown }).orderInvoiceStatus ===
    "object";
}

function invoiceSeriesEntry(entry: NumberSeriesEntry): NumberSeriesEntry {
  return normalizeNumberSeriesEntry(entry, {
    prefix: "INV-",
    startingNumber: "0001",
    suffix: "",
  });
}

async function getLastInvoiceSequence(
  shop: string,
  series?: NumberSeriesEntry,
): Promise<number | null> {
  const entry = invoiceSeriesEntry(
    series ?? (await loadNumberSeriesEntryForShop(shop, "invoice")),
  );
  const { readDocumentNumberSeriesState, recoverDocumentNumberFloor } =
    await import("./transaction-number.server");
  const { seriesKeyFromEntry } = await import("./transaction-number");
  const seriesState = await readDocumentNumberSeriesState(
    shop,
    "invoice",
    seriesKeyFromEntry(entry),
  );
  if (seriesState.generation > 1) {
    const floor = await recoverDocumentNumberFloor(shop, "invoice", entry);
    return floor.lastAllocatedSequence;
  }
  const recovered = await recoverInvoiceNumberHistory(shop, entry);
  const engineLast = await persistRecoveredDocumentFloor(shop, "invoice", entry);
  const last =
    recovered.lastAllocatedSequence == null
      ? engineLast
      : engineLast == null
        ? recovered.lastAllocatedSequence
        : Math.max(recovered.lastAllocatedSequence, engineLast);
  if (last != null) {
    await persistInvoiceNumberHighWater(shop, last);
  }
  return last;
}

/** Public: last allocated invoice sequence for Settings next-number preview. */
export async function getLastInvoiceAllocatedSequence(
  shop: string,
): Promise<number | null> {
  const series = invoiceSeriesEntry(
    await loadNumberSeriesEntryForShop(shop, "invoice"),
  );
  return getLastInvoiceSequence(shop, series);
}

async function getMaxInvoiceDigitWidth(
  shop: string,
  entry: NumberSeriesEntry,
  lastSequence?: number | null,
): Promise<number> {
  let width = Math.max(entry.startingNumber.replace(/\D/g, "").length, 1);
  if (typeof lastSequence === "number" && Number.isFinite(lastSequence)) {
    width = Math.max(width, String(Math.floor(lastSequence)).length);
  }
  // Orphan / manual numbers without sequence may use a wider digit pad.
  const orphanRows = await prisma.$queryRaw<
    Array<{ documentNumber: string | null }>
  >`
    SELECT "documentNumber"
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
      AND sequence IS NULL
      AND "documentNumber" IS NOT NULL
  `;
  for (const row of orphanRows) {
    if (!row.documentNumber) continue;
    const parsed = parseNumberSeriesDigits(row.documentNumber, entry);
    if (parsed) width = Math.max(width, parsed.digitWidth);
  }
  return width;
}

async function allocateNextInvoiceNumber(
  shop: string,
  series: NumberSeriesEntry,
): Promise<{ sequence: number; documentNumber: string }> {
  const entry = invoiceSeriesEntry(series);
  const peeked = await peekNextDocumentNumber(shop, "invoice", entry);
  return {
    sequence: peeked.sequence,
    documentNumber: peeked.documentNumber,
  };
}

/** Next invoice number that would be assigned (does not write). */
export async function peekNextInvoiceDocumentNumber(
  shop: string,
): Promise<string> {
  const series = await loadNumberSeriesEntryForShop(shop, "invoice");
  const { documentNumber } = await allocateNextInvoiceNumber(shop, series);
  return documentNumber;
}

/** Max digit width used by existing invoice numbers (for Settings preview pad). */
export async function getInvoiceNumberDigitWidth(
  shop: string,
): Promise<number> {
  const series = invoiceSeriesEntry(
    await loadNumberSeriesEntryForShop(shop, "invoice"),
  );
  const last = await getLastInvoiceSequence(shop, series);
  return getMaxInvoiceDigitWidth(shop, series, last);
}

/** Batch lookup: which order GIDs are marked invoiced for this shop. */
export async function getInvoicedOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Set<string>> {
  const marked = new Set<string>();
  if (orderGids.length === 0) return marked;

  const rows = await prisma.$queryRaw<OrderGidRow[]>`
    SELECT "orderGid"
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
      AND "orderGid" IN (${Prisma.join(orderGids)})
      AND "voidedAt" IS NULL
      AND COALESCE("lifecycleStatus", 'issued') = 'issued'
  `;
  for (const row of rows) marked.add(row.orderGid);
  return marked;
}

/** Batch lookup: invoicedAt timestamps for order GIDs. */
export async function getInvoicedAtByOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Map<string, Date>> {
  const meta = await getInvoicedMetaByOrderGids(shop, orderGids);
  const invoiced = new Map<string, Date>();
  for (const [orderGid, value] of meta) {
    invoiced.set(orderGid, value.invoicedAt);
  }
  return invoiced;
}

/** Batch lookup: invoice meta (date + document number) for order GIDs. */
export async function getInvoicedMetaByOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Map<string, InvoicedOrderMeta>> {
  const invoiced = new Map<string, InvoicedOrderMeta>();
  if (orderGids.length === 0) return invoiced;

  // Prefer raw SQL so this works even if the Prisma client is temporarily stale.
  let rows: OrderInvoiceNumberRow[];
  try {
    rows = await prisma.$queryRaw<OrderInvoiceNumberRow[]>`
      SELECT id, "orderGid", "invoicedAt", "createdAt", "updatedAt", "documentNumber", sequence, "customerNote", terms, "voidedAt", "archivedAt", "replacesInvoiceId", "lifecycleStatus", "numberingScope"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
        AND "orderGid" IN (${Prisma.join(orderGids)})
    `;
  } catch (error) {
    if (!isMissingVoidedAtColumnError(error)) throw error;
    rows = await prisma.$queryRaw<OrderInvoiceNumberRow[]>`
      SELECT "orderGid", "invoicedAt", "createdAt", "updatedAt", "documentNumber", sequence, "customerNote", terms
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
        AND "orderGid" IN (${Prisma.join(orderGids)})
    `;
  }
  const grouped = new Map<string, OrderInvoiceNumberRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.orderGid) ?? [];
    list.push(row);
    grouped.set(row.orderGid, list);
  }
  for (const [orderGid, group] of grouped) {
    const picked = pickMetaRow(group);
    if (picked) invoiced.set(orderGid, mapInvoicedMetaRow(picked));
  }
  return invoiced;
}

/** All invoiced meta for this shop (newest created first). */
export async function getAllInvoicedMeta(
  shop: string,
): Promise<Map<string, InvoicedOrderMeta>> {
  const invoiced = new Map<string, InvoicedOrderMeta>();
  let rows: OrderInvoiceNumberRow[];
  try {
    rows = await prisma.$queryRaw<OrderInvoiceNumberRow[]>`
      SELECT id, "orderGid", "invoicedAt", "createdAt", "updatedAt", "documentNumber", sequence, "customerNote", terms, "voidedAt", "archivedAt", "replacesInvoiceId", "lifecycleStatus", "numberingScope"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
      ORDER BY "createdAt" DESC
    `;
  } catch (error) {
    if (!isMissingVoidedAtColumnError(error)) throw error;
    rows = await prisma.$queryRaw<OrderInvoiceNumberRow[]>`
      SELECT "orderGid", "invoicedAt", "createdAt", "updatedAt", "documentNumber", sequence, "customerNote", terms
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
      ORDER BY "createdAt" DESC
    `;
  }
  const grouped = new Map<string, OrderInvoiceNumberRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.orderGid) ?? [];
    list.push(row);
    grouped.set(row.orderGid, list);
  }
  for (const [orderGid, group] of grouped) {
    const picked = pickMetaRow(group);
    if (picked) invoiced.set(orderGid, mapInvoicedMetaRow(picked));
  }
  return invoiced;
}

/** All order GIDs marked invoiced for this shop (newest created first). */
export async function getAllInvoicedOrderGids(
  shop: string,
): Promise<string[]> {
  if (hasInvoiceDelegate()) {
    const rows = await prisma.orderInvoiceStatus.findMany({
      where: { shop },
      select: { orderGid: true },
      orderBy: { createdAt: "desc" },
    });
    return [...new Set(rows.map((row) => row.orderGid))];
  }

  const rows = await prisma.$queryRaw<OrderGidRow[]>`
    SELECT "orderGid"
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
    ORDER BY "createdAt" DESC
  `;
  return [...new Set(rows.map((row) => row.orderGid))];
}

/**
 * Ensure every invoiced order has an INV- document number.
 * Allocates missing numbers in invoicedAt order (stable backfill).
 */
export async function ensureInvoiceDocumentNumbers(
  shop: string,
  orderGids: string[],
): Promise<Map<string, string>> {
  const numbers = new Map<string, string>();
  if (orderGids.length === 0) return numbers;

  const meta = await getInvoicedMetaByOrderGids(shop, orderGids);
  const series = await loadNumberSeriesEntryForShop(shop, "invoice");
  const missing = orderGids.filter((gid) => {
    const row = meta.get(gid);
    return row && !row.documentNumber;
  });

  for (const [gid, row] of meta) {
    if (row.documentNumber) numbers.set(gid, row.documentNumber);
  }

  // Stable order for backfill: oldest invoice first.
  missing.sort((a, b) => {
    const aAt = meta.get(a)?.invoicedAt?.getTime() ?? 0;
    const bAt = meta.get(b)?.invoicedAt?.getTime() ?? 0;
    return aAt - bAt;
  });

  const entry = invoiceSeriesEntry(series);
  for (const [gid, row] of meta) {
    if (row.documentNumber && row.sequence != null && row.id) {
      try {
        await prisma.$transaction(async (tx) => {
          await recordExistingDocumentNumber(tx, {
            shop,
            documentType: "invoice",
            entry,
            sequence: row.sequence!,
            documentNumber: row.documentNumber!,
            documentId: row.id,
            orderGid: gid,
            lifecycleStatus: row.voidedAt ? "voided" : "issued",
          });
        });
      } catch {
        // Reservation backfill is additive; existing numbers stay unchanged.
      }
    }
  }

  if (missing.length > 0) {
    for (const orderGid of missing) {
        const invoiceId = meta.get(orderGid)?.id;
        if (!invoiceId) continue;
        const assigned = await prisma.$transaction(async (tx) => {
          const current = await tx.$queryRaw<
            Array<{ documentNumber: string | null }>
          >`
            SELECT "documentNumber"
            FROM "OrderInvoiceStatus"
            WHERE shop = ${shop}
              AND id = ${invoiceId}
            LIMIT 1
            FOR UPDATE
          `;
          if (current[0]?.documentNumber) return current[0].documentNumber;
          const reserved = await reserveDocumentNumber(tx, {
            shop,
            documentType: "invoice",
            entry,
            documentId: invoiceId,
            orderGid,
            lifecycleStatus: "issued",
          });
          await tx.$executeRaw`
            UPDATE "OrderInvoiceStatus"
            SET
              sequence = ${reserved.sequence},
              "documentNumber" = ${reserved.documentNumber},
              "updatedAt" = CURRENT_TIMESTAMP
            WHERE shop = ${shop}
              AND id = ${invoiceId}
              AND "documentNumber" IS NULL
          `;
          return reserved.documentNumber;
        });
        if (assigned) numbers.set(orderGid, assigned);
    }
  }

  return numbers;
}

/** Mark a Shopify order as invoiced and assign an INV- document number. */
export async function markOrderInvoiced(shop: string, orderGid: string) {
  const series = invoiceSeriesEntry(
    await loadNumberSeriesEntryForShop(shop, "invoice"),
  );

  const issued = await withBoundedDatabaseRetry(() =>
    prisma.$transaction(async (tx) => {
      const { acquireDocumentNumberLock } = await import(
        "./transaction-number.server"
      );
      const { seriesKeyFromEntry } = await import("./transaction-number");
      await acquireDocumentNumberLock(
        tx,
        shop,
        "invoice",
        seriesKeyFromEntry(series),
      );
      const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext(${`billoxi-invoice:${shop}:${orderGid}`})) AS locked
      `;
      if (!lockRows[0]?.locked) {
        throw new RetryableDatabaseError("advisory lock busy");
      }

      const existing = await tx.$queryRaw<
        Array<{ id: string; documentNumber: string | null }>
      >`
        SELECT id, "documentNumber"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "orderGid" = ${orderGid}
        ORDER BY "invoicedAt" DESC
        FOR UPDATE
      `;
      const current = existing.find((row) => row.documentNumber) ?? existing[0];
      if (current?.documentNumber) {
        return {
          documentNumber: current.documentNumber,
          sequence: null as number | null,
          created: false,
        };
      }

      const invoiceId = current?.id ?? randomUUID();
      const allocated = await reserveDocumentNumber(tx, {
        shop,
        documentType: "invoice",
        entry: series,
        documentId: invoiceId,
        orderGid,
        lifecycleStatus: "issued",
      });

      if (current?.id) {
        await tx.$executeRaw`
          UPDATE "OrderInvoiceStatus"
          SET
            sequence = ${allocated.sequence},
            "documentNumber" = ${allocated.documentNumber},
            "updatedAt" = CURRENT_TIMESTAMP
          WHERE shop = ${shop}
            AND id = ${current.id}
            AND "documentNumber" IS NULL
        `;
      } else {
        await tx.$executeRaw`
          INSERT INTO "OrderInvoiceStatus" (
            id, shop, "orderGid", "invoicedAt", sequence, "documentNumber",
            "createdAt", "updatedAt"
          )
          VALUES (
            ${invoiceId},
            ${shop},
            ${orderGid},
            CURRENT_TIMESTAMP,
            ${allocated.sequence},
            ${allocated.documentNumber},
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP
          )
        `;
      }
      const { recordInvoiceReservationEvidence } = await import(
        "./invoice-test-number-reset.server"
      );
      await recordInvoiceReservationEvidence(shop, invoiceId, null, {
        unissued: true,
        db: tx,
      });

      return {
        documentNumber: allocated.documentNumber,
        sequence: allocated.sequence,
        created: true,
      };
    }),
  );

  if (issued.created && issued.sequence != null) {
    await raiseNumberSeriesNextSequence(shop, "invoice", issued.sequence + 1);
    await persistInvoiceNumberHighWater(shop, issued.sequence);
  }
  void unmarkOrdersDraft(shop, [orderGid]).catch(() => {});
  return issued.documentNumber;
}

function isUniqueViolation(error: unknown) {
  return (
    (error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002") ||
    (typeof error === "object" &&
      error &&
      "code" in error &&
      ((error as { code?: string }).code === "23505" ||
        (error as { code?: string }).code === "P2002")) ||
    /\b23505\b/.test(error instanceof Error ? error.message : String(error))
  );
}

/**
 * Allocate an invoice number and persist the financial snapshot in one
 * database transaction. Existing invoice numbers and snapshots are preserved.
 */
export async function markOrderInvoicedWithSnapshot(
  shop: string,
  orderGid: string,
  snapshot: {
    shop: string;
    orderGid: string;
  },
  options?: {
    allowReplacement?: boolean;
    correctionReason?: string;
  },
): Promise<string> {
  if (snapshot.shop !== shop || snapshot.orderGid !== orderGid) {
    throw new Error("Invoice snapshot tenant does not match the issuing shop.");
  }

  const series = invoiceSeriesEntry(
    await loadNumberSeriesEntryForShop(shop, "invoice"),
  );
  const payload = JSON.stringify(snapshot);
  const allowReplacement = options?.allowReplacement === true;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      const issued = await withBoundedDatabaseRetry(() => prisma.$transaction(async (tx) => {
        const { acquireDocumentNumberLock } = await import(
          "./transaction-number.server"
        );
        const { seriesKeyFromEntry } = await import("./transaction-number");
        await acquireDocumentNumberLock(
          tx,
          shop,
          "invoice",
          seriesKeyFromEntry(series),
        );
        const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
          SELECT pg_try_advisory_xact_lock(hashtext(${`billoxi-invoice:${shop}:${orderGid}`})) AS locked
        `;
        if (!lockRows[0]?.locked) {
          throw new RetryableDatabaseError("advisory lock busy");
        }

        const existing = await tx.$queryRaw<
          Array<{
            id: string;
            documentNumber: string | null;
            voidedAt: Date | null;
            lifecycleStatus: string | null;
          }>
        >`
          SELECT id, "documentNumber", "voidedAt", "lifecycleStatus"
          FROM "OrderInvoiceStatus"
          WHERE shop = ${shop}
            AND "orderGid" = ${orderGid}
          ORDER BY "invoicedAt" ASC
          FOR UPDATE
        `;

        const active = existing.find(
          (row) =>
            !row.voidedAt &&
            (row.lifecycleStatus || "issued") === "issued" &&
            row.documentNumber,
        );
        if (active?.documentNumber) {
          return {
            documentNumber: active.documentNumber,
            sequence: null as number | null,
            created: false,
            blocked: false,
          };
        }

        const historical = existing.filter((row) => row.documentNumber);
        if (historical.length > 0 && !allowReplacement) {
          return {
            documentNumber: historical[historical.length - 1]!.documentNumber!,
            sequence: null,
            created: false,
            blocked: false,
          };
        }

        if (existing.length === 0 && !allowReplacement) {
          const deletedHistory = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id
            FROM "DocumentNumberReservation"
            WHERE shop = ${shop}
              AND "documentType" = 'invoice'
              AND "orderGid" = ${orderGid}
              AND "lifecycleStatus" IN ('deleted', 'released')
            LIMIT 1
          `;
          if (deletedHistory[0]) {
            return {
              documentNumber: "",
              sequence: null,
              created: false,
              blocked: true,
            };
          }
        }

        if (historical.length > 0 && allowReplacement) {
          const activeBilling = existing.find(
            (row) =>
              !row.voidedAt && (row.lifecycleStatus || "issued") === "issued",
          );
          if (activeBilling) {
            const creditRows = await tx.$queryRaw<
              Array<{ creditAmount: string | null }>
            >`
              SELECT "creditAmount"
              FROM "OrderCreditNoteStatus"
              WHERE shop = ${shop}
                AND "invoiceId" = ${activeBilling.id}
                AND "voidedAt" IS NULL
            `;
            const credited = creditRows.reduce((sum, row) => {
              const amount = Number(row.creditAmount);
              return Number.isFinite(amount) ? sum + amount : sum;
            }, 0);
            const snapshotTotalRows = await tx.$queryRaw<
              Array<{ total: string | null }>
            >`
              SELECT "financialSnapshot" ->> 'total' AS total
              FROM "OrderInvoiceStatus"
              WHERE shop = ${shop}
                AND id = ${activeBilling.id}
              LIMIT 1
            `;
            const invoiceTotal = Number(snapshotTotalRows[0]?.total);
            const fullyCredited =
              (activeBilling.lifecycleStatus || "issued") === "credited" ||
              (Number.isFinite(invoiceTotal) &&
                invoiceTotal > 0 &&
                credited + 0.009 >= invoiceTotal);
            if (!fullyCredited) {
              throw new Error(
                "This sales order already has an active invoice. Void or fully credit the invoice before converting again.",
              );
            }
            await tx.$executeRaw`
              UPDATE "OrderInvoiceStatus"
              SET
                "lifecycleStatus" = 'credited',
                "updatedAt" = CURRENT_TIMESTAMP
              WHERE shop = ${shop}
                AND id = ${activeBilling.id}
            `;
          }
        }

        const invoiceId = randomUUID();
        const allocated = await reserveDocumentNumber(tx, {
          shop,
          documentType: "invoice",
          entry: series,
          documentId: invoiceId,
          orderGid,
          lifecycleStatus: "issued",
        });

        const replacesInvoiceId =
          historical.length > 0
            ? historical[historical.length - 1]!.id
            : null;

        let numberingScope: "live" | "test" = "live";
        try {
          const {
            getInvoiceNumberingMode,
            numberingScopeForMode,
          } = await import("./invoice-numbering-mode.server");
          numberingScope = numberingScopeForMode(
            await getInvoiceNumberingMode(shop),
          );
        } catch {
          numberingScope = "live";
        }

        await tx.$executeRaw`
          INSERT INTO "OrderInvoiceStatus" (
            id, shop, "orderGid", "invoicedAt", sequence, "documentNumber",
            "financialSnapshot", "snapshotCapturedAt", "lifecycleStatus",
            "seriesKey", "numberingScope", "replacesInvoiceId", "correctionReason",
            "createdAt", "updatedAt"
          )
          VALUES (
            ${invoiceId},
            ${shop},
            ${orderGid},
            CURRENT_TIMESTAMP,
            ${allocated.sequence},
            ${allocated.documentNumber},
            ${payload}::jsonb,
            CURRENT_TIMESTAMP,
            'issued',
            ${allocated.seriesKey},
            ${numberingScope},
            ${replacesInvoiceId},
            ${options?.correctionReason ?? null},
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP
          )
        `;
        const { recordInvoiceReservationEvidence } = await import(
          "./invoice-test-number-reset.server"
        );
        await recordInvoiceReservationEvidence(
          shop,
          invoiceId,
          payload as unknown as Record<string, unknown>,
          { db: tx },
        );

        return {
          documentNumber: allocated.documentNumber,
          sequence: allocated.sequence,
          created: true,
          blocked: false,
        };
      }));

      if (issued.blocked) {
        throw new Error(
          "A delayed or automatic event cannot recreate a deliberately deleted invoice. Convert the sales order explicitly to issue the next invoice.",
        );
      }
      if (issued.created && issued.sequence != null) {
        await raiseNumberSeriesNextSequence(shop, "invoice", issued.sequence + 1);
        await persistInvoiceNumberHighWater(shop, issued.sequence);
      }
      void unmarkOrdersDraft(shop, [orderGid]).catch(() => {});
      return issued.documentNumber;
    } catch (error) {
      if (
        (isUniqueViolation(error) || isRetryableDatabaseError(error)) &&
        attempt < 11
      ) {
        continue;
      }
      throw error;
    }
  }

  throw new Error("Invoice number could not be allocated.");
}

/** Clear invoiced flags (e.g. after fixing false positives from sales-order print). */
export async function clearAllOrderInvoiceStatuses() {
  throw new Error(ISSUED_INVOICE_DELETE_BLOCKED);
}

/** Permanently delete eligible invoices. Drafts are deleted separately. Tail reuse is eligibility-gated. */
export async function unmarkOrdersInvoiced(
  shop: string,
  orderGids: string[],
  options?: { confirmTestInvoice?: boolean },
) {
  const gids = orderGids.map((gid) => gid.trim()).filter(Boolean);
  if (gids.length === 0) return 0;
  const results = await deleteInvoicesForOrders(shop, gids, options);
  const deleted = results.filter((row) => row.ok).length;
  if (deleted === 0) {
    const { merchantSafeInvoiceDeleteError } = await import(
      "./invoice-lifecycle.server"
    );
    throw new Error(
      merchantSafeInvoiceDeleteError(
        new Error(results[0]?.error || "Invoice could not be deleted."),
      ),
    );
  }
  return deleted;
}

export async function unmarkOrdersInvoicedDetailed(
  shop: string,
  orderGids: string[],
  options?: { confirmTestInvoice?: boolean },
): Promise<InvoiceActionResult[]> {
  return deleteInvoicesForOrders(
    shop,
    orderGids.map((gid) => gid.trim()).filter(Boolean),
    options,
  );
}

/** Soft-void invoices (keeps history and number). */
export async function voidOrdersInvoice(shop: string, orderGids: string[]) {
  const gids = orderGids.map((gid) => gid.trim()).filter(Boolean);
  if (gids.length === 0) return 0;

  const meta = await getInvoicedMetaByOrderGids(shop, gids);
  const invoiceIds = [...meta.values()]
    .filter(
      (row) =>
        row.id &&
        !row.voidedAt &&
        (row.lifecycleStatus || "issued") === "issued",
    )
    .map((row) => row.id!);
  if (invoiceIds.length === 0) return 0;

  await prisma.$executeRaw`
    UPDATE "OrderInvoiceStatus"
    SET
      "voidedAt" = CURRENT_TIMESTAMP,
      "lifecycleStatus" = 'voided',
      "updatedAt" = CURRENT_TIMESTAMP
    WHERE shop = ${shop}
      AND id IN (${Prisma.join(invoiceIds)})
      AND "voidedAt" IS NULL
      AND COALESCE("lifecycleStatus", 'issued') = 'issued'
  `;
  try {
    await prisma.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET "lifecycleStatus" = 'voided'
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "documentId" IN (${Prisma.join(invoiceIds)})
        AND "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released')
    `;
  } catch {
    // Reservation history is additive; void still keeps the number occupied.
  }
  return invoiceIds.length;
}

export {
  canIssueReplacementInvoice,
  loadInvoicesForOrder,
  markInvoiceCredited,
  orderHasDeletedInvoiceHistory,
  pickInvoiceForLegacyLink,
};

export type UpdateInvoiceDetailsInput = {
  documentNumber: string;
  invoicedAt: Date;
  customerNote: string;
  terms: string;
};

/** Update invoice number, date, customer note, and terms for one order. */
export async function updateInvoiceDocumentDetails(
  shop: string,
  orderGid: string,
  input: UpdateInvoiceDetailsInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const documentNumber = input.documentNumber.trim();
  const invoicedAt = input.invoicedAt;
  const customerNote = input.customerNote.trim();
  const terms = input.terms.trim();

  if (!documentNumber) {
    return { ok: false, error: "Invoice number is required" };
  }
  if (Number.isNaN(invoicedAt.getTime())) {
    return { ok: false, error: "Invalid invoice date" };
  }

  const invoices = await loadInvoicesForOrder(shop, orderGid);
  const current = pickCurrentInvoice(invoices);
  if (!current) {
    return { ok: false, error: "Invoice not found" };
  }

  const previousNumber = (current.documentNumber || "").trim();
  const numberChanged = documentNumber !== previousNumber;

  if (numberChanged) {
    const decision = await evaluateInvoiceNumberChange(shop, current);
    if (!decision.allowed) {
      return { ok: false, error: decision.reason };
    }
  }

  try {
    const series = invoiceSeriesEntry(
      await loadNumberSeriesEntryForShop(shop, "invoice"),
    );

    if (numberChanged) {
      const availability = await assertManualDocumentNumberAvailable({
        shop,
        documentType: "invoice",
        entry: series,
        documentNumber,
        currentDocumentNumber: previousNumber,
      });
      if (availability) {
        return { ok: false, error: availability };
      }
    }

    const parsed = parseNumberSeriesDigits(documentNumber, series);
    const sequence = parsed?.sequence ?? null;
    const seriesKey = seriesKeyFromEntry(series);

    await prisma.$transaction(async (tx) => {
      if (numberChanged) {
        await acquireDocumentNumberLock(tx, shop, "invoice", seriesKey);
      }

      const conflict = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "documentNumber" = ${documentNumber}
          AND id <> ${current.id}
        LIMIT 1
      `;
      if (conflict[0]) {
        throw new Error(`Invoice number ${documentNumber} is already used`);
      }

      // Clear sequence on any other row that already owns this number, so the
      // unique (shop, sequence) constraint allows reassigning after a manual edit.
      if (sequence != null) {
        await tx.$executeRaw`
          UPDATE "OrderInvoiceStatus"
          SET sequence = NULL, "updatedAt" = CURRENT_TIMESTAMP
          WHERE shop = ${shop}
            AND sequence = ${sequence}
            AND id <> ${current.id}
        `;
      }

      await tx.$executeRaw`
        UPDATE "OrderInvoiceStatus"
        SET
          "documentNumber" = ${documentNumber},
          sequence = ${sequence},
          "invoicedAt" = ${invoicedAt},
          "customerNote" = ${customerNote || null},
          terms = ${terms || null},
          "updatedAt" = CURRENT_TIMESTAMP
        WHERE shop = ${shop}
          AND id = ${current.id}
      `;

      if (numberChanged) {
        // Keep identity (invoice id / order) — only remint the display number claim.
        if (previousNumber) {
          await tx.$executeRaw`
            UPDATE "DocumentNumberReservation"
            SET "lifecycleStatus" = 'released'
            WHERE shop = ${shop}
              AND "documentType" = 'invoice'
              AND (
                "documentId" = ${current.id}
                OR (
                  "documentId" IS NULL
                  AND "documentNumber" = ${previousNumber}
                )
              )
              AND "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released')
          `;
        }
        if (sequence != null) {
          const status = String(current.lifecycleStatus || "issued")
            .trim()
            .toLowerCase();
          const lifecycleStatus =
            status === "voided"
              ? ("voided" as const)
              : status === "reserved"
                ? ("reserved" as const)
                : ("issued" as const);
          await recordExistingDocumentNumber(tx, {
            shop,
            documentType: "invoice",
            entry: series,
            sequence,
            documentNumber,
            documentId: current.id,
            orderGid: current.orderGid,
            lifecycleStatus,
          });
        }
      }
    });

    // Keep auto-generate continuing after this number (INV-000100 → next INV-000101).
    if (numberChanged && parsed) {
      await raiseNumberSeriesNextSequence(shop, "invoice", parsed.sequence + 1);
      const allSeries = await loadNumberSeriesForShop(shop);
      const currentSeries = allSeries.invoice;
      const widened = widenStartingNumberPad(
        currentSeries.startingNumber,
        parsed.digitWidth,
      );
      if (widened !== currentSeries.startingNumber) {
        await saveNumberSeriesForShop(shop, {
          ...allSeries,
          invoice: {
            ...currentSeries,
            startingNumber: widened,
          },
        });
      }
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update invoice";
    if (/unique|duplicate|already used/i.test(message)) {
      return {
        ok: false,
        error: /already used/i.test(message)
          ? message
          : `Invoice number ${documentNumber} is already used`,
      };
    }
    return { ok: false, error: message };
  }

  return { ok: true };
}

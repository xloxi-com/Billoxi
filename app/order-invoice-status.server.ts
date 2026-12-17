import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  formatNumberSeriesValue,
  normalizeNumberSeriesEntry,
  parseNumberSeriesDigits,
  resolveNumberSeriesNextSequence,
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

type OrderGidRow = { orderGid: string };
type OrderInvoiceAtRow = { orderGid: string; invoicedAt: Date };
type OrderInvoiceNumberRow = {
  orderGid: string;
  invoicedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  documentNumber: string | null;
  sequence: number | null;
  customerNote: string | null;
  terms: string | null;
  voidedAt: Date | null;
};

export type InvoicedOrderMeta = {
  invoicedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  documentNumber: string | null;
  sequence: number | null;
  customerNote: string | null;
  terms: string | null;
  voidedAt: Date | null;
};

function mapInvoicedMetaRow(row: OrderInvoiceNumberRow): InvoicedOrderMeta {
  return {
    invoicedAt: row.invoicedAt,
    createdAt: row.createdAt ?? row.invoicedAt,
    updatedAt: row.updatedAt ?? row.invoicedAt,
    documentNumber: row.documentNumber,
    sequence: row.sequence,
    customerNote: row.customerNote,
    terms: row.terms,
    voidedAt: row.voidedAt ?? null,
  };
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
  const recovered = await recoverInvoiceNumberHistory(shop, entry);
  if (recovered.lastAllocatedSequence != null) {
    await persistInvoiceNumberHighWater(shop, recovered.lastAllocatedSequence);
  }
  return recovered.lastAllocatedSequence;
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
  const last = await getLastInvoiceSequence(shop, entry);
  const digitWidth = await getMaxInvoiceDigitWidth(shop, entry, last);
  const sequence = resolveNumberSeriesNextSequence(entry, last);
  const paddedEntry = {
    ...entry,
    startingNumber: widenStartingNumberPad(entry.startingNumber, digitWidth),
  };
  return {
    sequence,
    documentNumber: formatNumberSeriesValue(paddedEntry, sequence),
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
      SELECT "orderGid", "invoicedAt", "createdAt", "updatedAt", "documentNumber", sequence, "customerNote", terms, "voidedAt"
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
  for (const row of rows) {
    invoiced.set(row.orderGid, mapInvoicedMetaRow(row));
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
      SELECT "orderGid", "invoicedAt", "createdAt", "updatedAt", "documentNumber", sequence, "customerNote", terms, "voidedAt"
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
  for (const row of rows) {
    invoiced.set(row.orderGid, mapInvoicedMetaRow(row));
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
    return rows.map((row) => row.orderGid);
  }

  const rows = await prisma.$queryRaw<OrderGidRow[]>`
    SELECT "orderGid"
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
    ORDER BY "createdAt" DESC
  `;
  return rows.map((row) => row.orderGid);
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

  // Resolve next sequence once, then assign locally — avoids N full-table scans.
  if (missing.length > 0) {
    const entry = invoiceSeriesEntry(series);
    const last = await getLastInvoiceSequence(shop, entry);
    const digitWidth = await getMaxInvoiceDigitWidth(shop, entry, last);
    let nextSequence = resolveNumberSeriesNextSequence(entry, last);
    const paddedEntry = {
      ...entry,
      startingNumber: widenStartingNumberPad(entry.startingNumber, digitWidth),
    };

    for (const orderGid of missing) {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const sequence = nextSequence;
        const documentNumber = formatNumberSeriesValue(paddedEntry, sequence);
        try {
          const updated = await prisma.$executeRaw`
            UPDATE "OrderInvoiceStatus"
            SET
              sequence = ${sequence},
              "documentNumber" = ${documentNumber},
              "updatedAt" = CURRENT_TIMESTAMP
            WHERE shop = ${shop}
              AND "orderGid" = ${orderGid}
              AND "documentNumber" IS NULL
          `;
          if (Number(updated) > 0) {
            numbers.set(orderGid, documentNumber);
            nextSequence += 1;
            break;
          }

          const existing = await prisma.$queryRaw<
            Array<{ documentNumber: string | null }>
          >`
            SELECT "documentNumber"
            FROM "OrderInvoiceStatus"
            WHERE shop = ${shop}
              AND "orderGid" = ${orderGid}
            LIMIT 1
          `;
          if (existing[0]?.documentNumber) {
            numbers.set(orderGid, existing[0].documentNumber);
          }
          break;
        } catch (error) {
          const isUnique =
            (error instanceof Prisma.PrismaClientKnownRequestError &&
              error.code === "P2002") ||
            (typeof error === "object" &&
              error &&
              "code" in error &&
              (error as { code?: string }).code === "23505");
          if (isUnique) {
            nextSequence += 1;
            continue;
          }
          throw error;
        }
      }
    }
    await raiseNumberSeriesNextSequence(shop, "invoice", nextSequence);
    await persistInvoiceNumberHighWater(shop, nextSequence - 1);
  }

  return numbers;
}

async function assignInvoiceNumberToOrder(
  shop: string,
  orderGid: string,
  series: NumberSeriesEntry,
): Promise<string | null> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { sequence, documentNumber } = await allocateNextInvoiceNumber(
      shop,
      series,
    );

    try {
      const updated = await prisma.$executeRaw`
        UPDATE "OrderInvoiceStatus"
        SET
          sequence = ${sequence},
          "documentNumber" = ${documentNumber},
          "updatedAt" = CURRENT_TIMESTAMP
        WHERE shop = ${shop}
          AND "orderGid" = ${orderGid}
          AND "documentNumber" IS NULL
      `;
      if (Number(updated) > 0) {
        await raiseNumberSeriesNextSequence(shop, "invoice", sequence + 1);
        await persistInvoiceNumberHighWater(shop, sequence);
        return documentNumber;
      }

      const existing = await prisma.$queryRaw<
        Array<{ documentNumber: string | null }>
      >`
        SELECT "documentNumber"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND "orderGid" = ${orderGid}
        LIMIT 1
      `;
      return existing[0]?.documentNumber ?? null;
    } catch (error) {
      // Unique conflict on sequence/documentNumber — retry with next value.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        continue;
      }
      // Postgres unique_violation
      if (
        typeof error === "object" &&
        error &&
        "code" in error &&
        (error as { code?: string }).code === "23505"
      ) {
        continue;
      }
      throw error;
    }
  }

  return null;
}

/** Mark a Shopify order as invoiced and assign an INV- document number. */
export async function markOrderInvoiced(shop: string, orderGid: string) {
  const series = await loadNumberSeriesEntryForShop(shop, "invoice");

  const existing = await prisma.$queryRaw<
    Array<{ documentNumber: string | null }>
  >`
    SELECT "documentNumber"
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
      AND "orderGid" = ${orderGid}
    LIMIT 1
  `;

  if (existing[0]?.documentNumber) {
    await prisma.$executeRaw`
      UPDATE "OrderInvoiceStatus"
      SET "invoicedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop} AND "orderGid" = ${orderGid}
    `;
    void unmarkOrdersDraft(shop, [orderGid]).catch(() => {});
    return existing[0].documentNumber;
  }

  if (existing[0]) {
    const assigned =
      (await assignInvoiceNumberToOrder(shop, orderGid, series)) ?? "";
    void unmarkOrdersDraft(shop, [orderGid]).catch(() => {});
    return assigned;
  }

  const { sequence, documentNumber: allocatedNumber } =
    await allocateNextInvoiceNumber(shop, series);
  await prisma.$executeRaw`
    INSERT INTO "OrderInvoiceStatus" (
      id, shop, "orderGid", "invoicedAt", sequence, "documentNumber", "createdAt", "updatedAt"
    )
    VALUES (
      ${randomUUID()},
      ${shop},
      ${orderGid},
      CURRENT_TIMESTAMP,
      ${sequence},
      ${allocatedNumber},
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT (shop, "orderGid")
    DO UPDATE SET
      "invoicedAt" = CURRENT_TIMESTAMP,
      "updatedAt" = CURRENT_TIMESTAMP
  `;

  // If conflict row already existed without a number, assign now.
  const documentNumber =
    (await assignInvoiceNumberToOrder(shop, orderGid, series)) ||
    allocatedNumber;

  await raiseNumberSeriesNextSequence(shop, "invoice", sequence + 1);
  await persistInvoiceNumberHighWater(shop, sequence);

  // Issued invoice replaces any draft for this order.
  void unmarkOrdersDraft(shop, [orderGid]).catch(() => {});

  return documentNumber;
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
): Promise<string> {
  if (snapshot.shop !== shop || snapshot.orderGid !== orderGid) {
    throw new Error("Invoice snapshot tenant does not match the issuing shop.");
  }

  const series = await loadNumberSeriesEntryForShop(shop, "invoice");
  const payload = JSON.stringify(snapshot);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const issued = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtext(${`billoxi-invoice:${shop}`}))
        `;

        const existing = await tx.$queryRaw<
          Array<{ documentNumber: string | null }>
        >`
          SELECT "documentNumber"
          FROM "OrderInvoiceStatus"
          WHERE shop = ${shop}
            AND "orderGid" = ${orderGid}
          FOR UPDATE
        `;

        if (existing[0]?.documentNumber) {
          return {
            documentNumber: existing[0].documentNumber,
            sequence: null as number | null,
            created: false,
          };
        }

        const allocated = await allocateNextInvoiceNumber(shop, series);

        if (existing[0]) {
          const updated = await tx.$executeRaw`
            UPDATE "OrderInvoiceStatus"
            SET
              sequence = ${allocated.sequence},
              "documentNumber" = ${allocated.documentNumber},
              "financialSnapshot" = ${payload}::jsonb,
              "snapshotCapturedAt" = CURRENT_TIMESTAMP,
              "updatedAt" = CURRENT_TIMESTAMP
            WHERE shop = ${shop}
              AND "orderGid" = ${orderGid}
              AND "documentNumber" IS NULL
              AND "financialSnapshot" IS NULL
          `;
          if (Number(updated) === 0) {
            const raced = await tx.$queryRaw<
              Array<{ documentNumber: string | null }>
            >`
              SELECT "documentNumber"
              FROM "OrderInvoiceStatus"
              WHERE shop = ${shop}
                AND "orderGid" = ${orderGid}
              LIMIT 1
            `;
            if (raced[0]?.documentNumber) {
              return {
                documentNumber: raced[0].documentNumber,
                sequence: null,
                created: false,
              };
            }
            throw new Error("Invoice snapshot could not be saved.");
          }
        } else {
          await tx.$executeRaw`
            INSERT INTO "OrderInvoiceStatus" (
              id, shop, "orderGid", "invoicedAt", sequence, "documentNumber",
              "financialSnapshot", "snapshotCapturedAt", "createdAt", "updatedAt"
            )
            VALUES (
              ${randomUUID()},
              ${shop},
              ${orderGid},
              CURRENT_TIMESTAMP,
              ${allocated.sequence},
              ${allocated.documentNumber},
              ${payload}::jsonb,
              CURRENT_TIMESTAMP,
              CURRENT_TIMESTAMP,
              CURRENT_TIMESTAMP
            )
          `;
        }

        const highWaterReady = await tx.$queryRaw<Array<{ ready: boolean }>>`
          SELECT to_regclass('public."InvoiceNumberHighWater"') IS NOT NULL AS ready
        `;
        if (highWaterReady[0]?.ready) {
          await tx.$executeRaw`
            INSERT INTO "InvoiceNumberHighWater" (
              id, shop, "lastAllocatedSequence", "createdAt", "updatedAt"
            )
            VALUES (
              ${randomUUID()},
              ${shop},
              ${allocated.sequence},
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

        return {
          documentNumber: allocated.documentNumber,
          sequence: allocated.sequence,
          created: true,
        };
      });

      if (issued.created && issued.sequence != null) {
        await raiseNumberSeriesNextSequence(shop, "invoice", issued.sequence + 1);
        await persistInvoiceNumberHighWater(shop, issued.sequence);
      }
      void unmarkOrdersDraft(shop, [orderGid]).catch(() => {});
      return issued.documentNumber;
    } catch (error) {
      if (isUniqueViolation(error) && attempt < 7) continue;
      throw error;
    }
  }

  throw new Error("Invoice number could not be allocated.");
}

const ISSUED_INVOICE_DELETE_BLOCKED =
  "Issued invoices cannot be deleted. Void the invoice to keep its number, financial snapshot, and audit history.";

/** Clear invoiced flags (e.g. after fixing false positives from sales-order print). */
export async function clearAllOrderInvoiceStatuses() {
  throw new Error(ISSUED_INVOICE_DELETE_BLOCKED);
}

/** Remove invoice records for the given orders (Shopify order is kept). */
export async function unmarkOrdersInvoiced(shop: string, orderGids: string[]) {
  const gids = orderGids.map((gid) => gid.trim()).filter(Boolean);
  if (gids.length === 0) return 0;

  const meta = await getInvoicedMetaByOrderGids(shop, gids);
  if ([...meta.values()].some((row) => row.voidedAt)) {
    throw new Error("Voided invoices cannot be deleted.");
  }

  throw new Error(ISSUED_INVOICE_DELETE_BLOCKED);
}

/** Soft-void invoices (keeps history; Voided badge; cannot be deleted). */
export async function voidOrdersInvoice(shop: string, orderGids: string[]) {
  const gids = orderGids.map((gid) => gid.trim()).filter(Boolean);
  if (gids.length === 0) return 0;

  await prisma.$executeRaw`
    UPDATE "OrderInvoiceStatus"
    SET "voidedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
    WHERE shop = ${shop}
      AND "orderGid" IN (${Prisma.join(gids)})
      AND "voidedAt" IS NULL
  `;
  return gids.length;
}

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

  const existing = await prisma.$queryRaw<Array<{ orderGid: string }>>`
    SELECT "orderGid"
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
      AND "orderGid" = ${orderGid}
    LIMIT 1
  `;
  if (!existing[0]) {
    return { ok: false, error: "Invoice not found" };
  }

  const conflict = await prisma.$queryRaw<Array<{ orderGid: string }>>`
    SELECT "orderGid"
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
      AND "documentNumber" = ${documentNumber}
      AND "orderGid" <> ${orderGid}
    LIMIT 1
  `;
  if (conflict[0]) {
    return {
      ok: false,
      error: `Invoice number ${documentNumber} is already used`,
    };
  }

  try {
    const series = invoiceSeriesEntry(
      await loadNumberSeriesEntryForShop(shop, "invoice"),
    );
    const parsed = parseNumberSeriesDigits(documentNumber, series);
    const sequence = parsed?.sequence ?? null;

    // Clear sequence on any other row that already owns this number, so the
    // unique (shop, sequence) constraint allows reassigning after a manual edit.
    if (sequence != null) {
      await prisma.$executeRaw`
        UPDATE "OrderInvoiceStatus"
        SET sequence = NULL, "updatedAt" = CURRENT_TIMESTAMP
        WHERE shop = ${shop}
          AND sequence = ${sequence}
          AND "orderGid" <> ${orderGid}
      `;
    }

    await prisma.$executeRaw`
      UPDATE "OrderInvoiceStatus"
      SET
        "documentNumber" = ${documentNumber},
        sequence = ${sequence},
        "invoicedAt" = ${invoicedAt},
        "customerNote" = ${customerNote || null},
        terms = ${terms || null},
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop}
        AND "orderGid" = ${orderGid}
    `;

    // Keep auto-generate continuing after this number (INV-000100 → next INV-000101).
    if (parsed) {
      const allSeries = await loadNumberSeriesForShop(shop);
      const current = allSeries.invoice;
      const widened = widenStartingNumberPad(
        current.startingNumber,
        parsed.digitWidth,
      );
      if (widened !== current.startingNumber) {
        await saveNumberSeriesForShop(shop, {
          ...allSeries,
          invoice: {
            ...current,
            startingNumber: widened,
          },
        });
      }
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update invoice";
    if (/unique|duplicate/i.test(message)) {
      return {
        ok: false,
        error: `Invoice number ${documentNumber} is already used`,
      };
    }
    return { ok: false, error: message };
  }

  return { ok: true };
}

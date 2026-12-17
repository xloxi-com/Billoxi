import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  normalizeNumberSeriesEntry,
  type NumberSeriesEntry,
} from "./number-series";
import { loadNumberSeriesEntryForShop, raiseNumberSeriesNextSequence } from "./shop-settings.server";
import { withBoundedDatabaseRetry } from "./db-retry.server";
import { reserveDocumentNumber } from "./transaction-number.server";
import { withFinancialWrite } from "./financial-maintenance.server";

type OrderGidRow = { orderGid: string };

export type DraftOrderMeta = {
  orderGid: string;
  draftedAt: Date;
  createdAt: Date;
  documentNumber: string | null;
  sequence: number | null;
  customerNote: string | null;
  terms: string | null;
};

function hasDraftDelegate() {
  return (
    typeof (prisma as { orderInvoiceDraftStatus?: unknown })
      .orderInvoiceDraftStatus === "object"
  );
}

function draftSeriesEntry(entry: NumberSeriesEntry): NumberSeriesEntry {
  return normalizeNumberSeriesEntry(entry, {
    prefix: "DFT-",
    startingNumber: "0001",
    suffix: "",
    entryMode: "auto",
  });
}

async function getLastDraftSequence(shop: string): Promise<number | null> {
  const { persistRecoveredDocumentFloor } = await import(
    "./transaction-number.server"
  );
  const series = draftSeriesEntry(
    await loadNumberSeriesEntryForShop(shop, "draft"),
  );
  const recovered = await persistRecoveredDocumentFloor(shop, "draft", series);
  const maxRows = await prisma.$queryRaw<Array<{ maxSeq: number | null }>>`
    SELECT MAX(sequence) AS "maxSeq"
    FROM "OrderInvoiceDraftStatus"
    WHERE shop = ${shop}
  `;
  const max = maxRows[0]?.maxSeq;
  const visible = typeof max === "number" && Number.isFinite(max) ? max : null;
  if (recovered == null) return visible;
  if (visible == null) return recovered;
  return Math.max(recovered, visible);
}

/** Public: last allocated draft sequence for Settings Transaction numbers. */
export async function getLastDraftAllocatedSequence(
  shop: string,
): Promise<number | null> {
  return getLastDraftSequence(shop);
}

function isUniqueConflict(error: unknown): boolean {
  return Boolean(
    (error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002") ||
    (typeof error === "object" &&
      error &&
      "code" in error &&
      (error as { code?: string }).code === "23505"),
  );
}

/** All draft-invoice order GIDs for this shop (newest first). */
export async function getAllDraftOrderGids(shop: string): Promise<string[]> {
  try {
    if (hasDraftDelegate()) {
      const rows = await prisma.orderInvoiceDraftStatus.findMany({
        where: { shop },
        select: { orderGid: true },
        orderBy: { draftedAt: "desc" },
      });
      return rows.map((row) => row.orderGid);
    }
  } catch {
    // Fall through to raw SQL.
  }

  try {
    const rows = await prisma.$queryRaw<OrderGidRow[]>`
      SELECT "orderGid"
      FROM "OrderInvoiceDraftStatus"
      WHERE shop = ${shop}
      ORDER BY "draftedAt" DESC
    `;
    return rows.map((row) => row.orderGid);
  } catch {
    return [];
  }
}

/** Batch meta for drafts (sort / list / numbers). */
export async function getDraftMetaByOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Map<string, DraftOrderMeta>> {
  const map = new Map<string, DraftOrderMeta>();
  if (orderGids.length === 0) return map;

  try {
    if (hasDraftDelegate()) {
      const rows = await prisma.orderInvoiceDraftStatus.findMany({
        where: { shop, orderGid: { in: orderGids } },
        select: {
          orderGid: true,
          draftedAt: true,
          createdAt: true,
          documentNumber: true,
          sequence: true,
          customerNote: true,
          terms: true,
        },
      });
      for (const row of rows) {
        map.set(row.orderGid, {
          orderGid: row.orderGid,
          draftedAt: row.draftedAt,
          createdAt: row.createdAt,
          documentNumber: row.documentNumber,
          sequence: row.sequence,
          customerNote: row.customerNote,
          terms: row.terms,
        });
      }
      return map;
    }
  } catch {
    // Fall through.
  }

  try {
    const rows = await prisma.$queryRaw<
      Array<{
        orderGid: string;
        draftedAt: Date;
        createdAt: Date;
        documentNumber: string | null;
        sequence: number | null;
        customerNote: string | null;
        terms: string | null;
      }>
    >`
      SELECT
        "orderGid",
        "draftedAt",
        "createdAt",
        "documentNumber",
        sequence,
        "customerNote",
        terms
      FROM "OrderInvoiceDraftStatus"
      WHERE shop = ${shop}
        AND "orderGid" IN (${Prisma.join(orderGids)})
    `;
    for (const row of rows) {
      map.set(row.orderGid, {
        orderGid: row.orderGid,
        draftedAt: row.draftedAt,
        createdAt: row.createdAt,
        documentNumber: row.documentNumber,
        sequence: row.sequence,
        customerNote: row.customerNote,
        terms: row.terms,
      });
    }
  } catch {
    // ignore
  }
  return map;
}

/** All draft meta for this shop (newest drafted first). */
export async function getAllDraftMeta(
  shop: string,
): Promise<Map<string, DraftOrderMeta>> {
  const map = new Map<string, DraftOrderMeta>();
  try {
    const rows = await prisma.$queryRaw<
      Array<{
        orderGid: string;
        draftedAt: Date;
        createdAt: Date;
        documentNumber: string | null;
        sequence: number | null;
        customerNote: string | null;
        terms: string | null;
      }>
    >`
      SELECT
        "orderGid",
        "draftedAt",
        "createdAt",
        "documentNumber",
        sequence,
        "customerNote",
        terms
      FROM "OrderInvoiceDraftStatus"
      WHERE shop = ${shop}
      ORDER BY "draftedAt" DESC
    `;
    for (const row of rows) {
      map.set(row.orderGid, {
        orderGid: row.orderGid,
        draftedAt: row.draftedAt,
        createdAt: row.createdAt,
        documentNumber: row.documentNumber,
        sequence: row.sequence,
        customerNote: row.customerNote,
        terms: row.terms,
      });
    }
  } catch {
    // ignore
  }
  return map;
}

/** Batch lookup: which order GIDs have a draft for this shop. */
export async function getDraftOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Set<string>> {
  const marked = new Set<string>();
  if (orderGids.length === 0) return marked;

  if (hasDraftDelegate()) {
    try {
      const rows = await prisma.orderInvoiceDraftStatus.findMany({
        where: { shop, orderGid: { in: orderGids } },
        select: { orderGid: true },
      });
      for (const row of rows) marked.add(row.orderGid);
      return marked;
    } catch {
      // Fall through.
    }
  }

  try {
    const rows = await prisma.$queryRaw<OrderGidRow[]>`
      SELECT "orderGid"
      FROM "OrderInvoiceDraftStatus"
      WHERE shop = ${shop}
        AND "orderGid" IN (${Prisma.join(orderGids)})
    `;
    for (const row of rows) marked.add(row.orderGid);
  } catch {
    // ignore
  }
  return marked;
}

/**
 * Ensure every draft order has a DFT- document number.
 * Allocates missing numbers in draftedAt order (stable backfill).
 */
export async function ensureDraftDocumentNumbers(
  shop: string,
  orderGids: string[],
): Promise<Map<string, string>> {
  const numbers = new Map<string, string>();
  if (orderGids.length === 0) return numbers;

  const meta = await getDraftMetaByOrderGids(shop, orderGids);
  const missing = orderGids.filter(
    (gid) => !meta.get(gid)?.documentNumber?.trim(),
  );

  for (const [gid, row] of meta) {
    if (row.documentNumber) numbers.set(gid, row.documentNumber);
  }

  missing.sort((a, b) => {
    const aAt = meta.get(a)?.draftedAt?.getTime() ?? 0;
    const bAt = meta.get(b)?.draftedAt?.getTime() ?? 0;
    return aAt - bAt;
  });

  for (const orderGid of missing) {
    try {
      const documentNumber = (await markOrderDraft(shop, orderGid))?.trim();
      if (documentNumber) numbers.set(orderGid, documentNumber);
    } catch (error) {
      console.error("Draft number ensure failed:", orderGid, error);
    }
  }

  return numbers;
}

/** Mark a Shopify order / draft order as a draft invoice and assign DFT- number. */
export async function markOrderDraft(shop: string, orderGid: string) {
  return withFinancialWrite(shop, "draft-finalize", () =>
    markOrderDraftUnlocked(shop, orderGid),
  );
}

async function markOrderDraftUnlocked(shop: string, orderGid: string) {
  const existing = await prisma.$queryRaw<
    Array<{ documentNumber: string | null }>
  >`
    SELECT "documentNumber"
    FROM "OrderInvoiceDraftStatus"
    WHERE shop = ${shop}
      AND "orderGid" = ${orderGid}
    LIMIT 1
  `;

  if (existing[0]?.documentNumber) {
    await prisma.$executeRaw`
      UPDATE "OrderInvoiceDraftStatus"
      SET "draftedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop} AND "orderGid" = ${orderGid}
    `;
    return existing[0].documentNumber;
  }

  const series = draftSeriesEntry(await loadNumberSeriesEntryForShop(shop, "draft"));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const allocated = await withBoundedDatabaseRetry(() =>
        prisma.$transaction(async (tx) => {
          const current = await tx.$queryRaw<
            Array<{ id: string; documentNumber: string | null }>
          >`
            SELECT id, "documentNumber"
            FROM "OrderInvoiceDraftStatus"
            WHERE shop = ${shop}
              AND "orderGid" = ${orderGid}
            LIMIT 1
            FOR UPDATE
          `;
          if (current[0]?.documentNumber) {
            return {
              sequence: null as number | null,
              documentNumber: current[0].documentNumber,
            };
          }
          const documentId = current[0]?.id ?? randomUUID();
          const reserved = await reserveDocumentNumber(tx, {
            shop,
            documentType: "draft",
            entry: series,
            documentId,
            orderGid,
            lifecycleStatus: "issued",
          });
          if (current[0]) {
            await tx.$executeRaw`
              UPDATE "OrderInvoiceDraftStatus"
              SET
                sequence = ${reserved.sequence},
                "documentNumber" = ${reserved.documentNumber},
                "draftedAt" = CURRENT_TIMESTAMP,
                "updatedAt" = CURRENT_TIMESTAMP
              WHERE shop = ${shop}
                AND id = ${current[0].id}
            `;
          } else {
            await tx.$executeRaw`
              INSERT INTO "OrderInvoiceDraftStatus" (
                id, shop, "orderGid", "draftedAt", sequence, "documentNumber",
                "createdAt", "updatedAt"
              )
              VALUES (
                ${documentId},
                ${shop},
                ${orderGid},
                CURRENT_TIMESTAMP,
                ${reserved.sequence},
                ${reserved.documentNumber},
                CURRENT_TIMESTAMP,
                CURRENT_TIMESTAMP
              )
            `;
          }
          return reserved;
        }),
      );
      if (allocated.sequence != null) {
        await raiseNumberSeriesNextSequence(shop, "draft", allocated.sequence + 1);
      }
      return allocated.documentNumber;
    } catch (error) {
      if (isUniqueConflict(error)) {
        const after = await prisma.$queryRaw<
          Array<{ documentNumber: string | null }>
        >`
          SELECT "documentNumber"
          FROM "OrderInvoiceDraftStatus"
          WHERE shop = ${shop}
            AND "orderGid" = ${orderGid}
          LIMIT 1
        `;
        if (after[0]?.documentNumber) return after[0].documentNumber;
        continue;
      }
      throw error;
    }
  }

  const fallback = await prisma.$queryRaw<
    Array<{ documentNumber: string | null }>
  >`
    SELECT "documentNumber"
    FROM "OrderInvoiceDraftStatus"
    WHERE shop = ${shop}
      AND "orderGid" = ${orderGid}
    LIMIT 1
  `;
  if (fallback[0]?.documentNumber) return fallback[0].documentNumber;

  throw new Error(`Failed to assign a draft number for ${orderGid}`);
}

/** Remove draft marks for the given orders. */
export async function unmarkOrdersDraft(
  shop: string,
  orderGids: string[],
): Promise<number> {
  return withFinancialWrite(shop, "draft-delete", () =>
    unmarkOrdersDraftUnlocked(shop, orderGids),
  );
}

async function unmarkOrdersDraftUnlocked(
  shop: string,
  orderGids: string[],
): Promise<number> {
  if (orderGids.length === 0) return 0;

  await getLastDraftSequence(shop);

  if (hasDraftDelegate()) {
    try {
      const result = await prisma.orderInvoiceDraftStatus.deleteMany({
        where: { shop, orderGid: { in: orderGids } },
      });
      return result.count;
    } catch {
      // Fall through.
    }
  }

  const result = await prisma.$executeRaw`
    DELETE FROM "OrderInvoiceDraftStatus"
    WHERE shop = ${shop}
      AND "orderGid" IN (${Prisma.join(orderGids)})
  `;
  return Number(result);
}

/** Update draft document details (number / date / note / terms). */
export async function updateDraftDocumentDetails(
  shop: string,
  orderGid: string,
  input: {
    documentNumber?: string | null;
    draftedAt?: Date | null;
    customerNote?: string | null;
    terms?: string | null;
  },
): Promise<void> {
  return withFinancialWrite(shop, "draft-update", () =>
    updateDraftDocumentDetailsUnlocked(shop, orderGid, input),
  );
}

async function updateDraftDocumentDetailsUnlocked(
  shop: string,
  orderGid: string,
  input: {
    documentNumber?: string | null;
    draftedAt?: Date | null;
    customerNote?: string | null;
    terms?: string | null;
  },
): Promise<void> {
  const sets: Prisma.Sql[] = [
    Prisma.sql`"updatedAt" = CURRENT_TIMESTAMP`,
  ];
  if (input.documentNumber !== undefined) {
    sets.push(Prisma.sql`"documentNumber" = ${input.documentNumber}`);
  }
  if (input.draftedAt !== undefined) {
    sets.push(Prisma.sql`"draftedAt" = ${input.draftedAt}`);
  }
  if (input.customerNote !== undefined) {
    sets.push(Prisma.sql`"customerNote" = ${input.customerNote}`);
  }
  if (input.terms !== undefined) {
    sets.push(Prisma.sql`terms = ${input.terms}`);
  }
  await prisma.$executeRaw`
    UPDATE "OrderInvoiceDraftStatus"
    SET ${Prisma.join(sets)}
    WHERE shop = ${shop}
      AND "orderGid" = ${orderGid}
  `;
}

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  normalizeNumberSeriesEntry,
  type NumberSeriesEntry,
} from "./number-series";
import { loadNumberSeriesEntryForShop, raiseNumberSeriesNextSequence } from "./shop-settings.server";
import { withBoundedDatabaseRetry } from "./db-retry.server";
import {
  recordExistingDocumentNumber,
  reserveDocumentNumber,
} from "./transaction-number.server";
import { withFinancialWrite } from "./financial-maintenance.server";

type OrderGidRow = { orderGid: string };

export type PackingSlipOrderMeta = {
  orderGid: string;
  convertedAt: Date;
  createdAt: Date;
  documentNumber: string | null;
  sequence: number | null;
};

function hasPackingSlipDelegate() {
  return (
    typeof (prisma as { orderPackingSlipStatus?: unknown })
      .orderPackingSlipStatus === "object"
  );
}

function packingSlipSeriesEntry(entry: NumberSeriesEntry): NumberSeriesEntry {
  return normalizeNumberSeriesEntry(entry, {
    prefix: "PS-",
    startingNumber: "0001",
    suffix: "",
  });
}

export async function getLastPackingSlipAllocatedSequence(
  shop: string,
): Promise<number | null> {
  return getLastPackingSlipSequence(shop);
}

async function getLastPackingSlipSequence(
  shop: string,
): Promise<number | null> {
  const { persistRecoveredDocumentFloor } = await import(
    "./transaction-number.server"
  );
  const series = packingSlipSeriesEntry(
    await loadNumberSeriesEntryForShop(shop, "packing-slip"),
  );
  const recovered = await persistRecoveredDocumentFloor(
    shop,
    "packing-slip",
    series,
  );
  const maxRows = await prisma.$queryRaw<Array<{ maxSeq: number | null }>>`
    SELECT MAX(sequence) AS "maxSeq"
    FROM "OrderPackingSlipStatus"
    WHERE shop = ${shop}
  `;
  const max = maxRows[0]?.maxSeq;
  const visible = typeof max === "number" && Number.isFinite(max) ? max : null;
  if (recovered == null) return visible;
  if (visible == null) return recovered;
  return Math.max(recovered, visible);
}

function isUniqueConflict(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  ) {
    return true;
  }
  return Boolean(
    typeof error === "object" &&
      error &&
      "code" in error &&
      (error as { code?: string }).code === "23505",
  );
}

/** All packing-slip order GIDs for this shop (newest first). */
export async function getAllPackingSlipOrderGids(
  shop: string,
): Promise<string[]> {
  try {
    if (hasPackingSlipDelegate()) {
      const rows = await prisma.orderPackingSlipStatus.findMany({
        where: { shop },
        select: { orderGid: true },
        orderBy: { convertedAt: "desc" },
      });
      return rows.map((row) => row.orderGid);
    }
  } catch {
    // Fall through to raw SQL.
  }

  try {
    const rows = await prisma.$queryRaw<OrderGidRow[]>`
      SELECT "orderGid"
      FROM "OrderPackingSlipStatus"
      WHERE shop = ${shop}
      ORDER BY "convertedAt" DESC
    `;
    return rows.map((row) => row.orderGid);
  } catch {
    return [];
  }
}

/** Batch meta for packing slips (sort / list / numbers). */
export async function getPackingSlipMetaByOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Map<string, PackingSlipOrderMeta>> {
  const map = new Map<string, PackingSlipOrderMeta>();
  if (orderGids.length === 0) return map;

  try {
    if (hasPackingSlipDelegate()) {
      const rows = await prisma.orderPackingSlipStatus.findMany({
        where: { shop, orderGid: { in: orderGids } },
        select: {
          orderGid: true,
          convertedAt: true,
          createdAt: true,
          documentNumber: true,
          sequence: true,
        },
      });
      for (const row of rows) {
        map.set(row.orderGid, {
          orderGid: row.orderGid,
          convertedAt: row.convertedAt,
          createdAt: row.createdAt,
          documentNumber: row.documentNumber,
          sequence: row.sequence,
        });
      }
      return map;
    }
  } catch {
    // Fall through — older clients may lack number columns.
  }

  try {
    const rows = await prisma.$queryRaw<
      Array<{
        orderGid: string;
        convertedAt: Date;
        createdAt: Date;
        documentNumber: string | null;
        sequence: number | null;
      }>
    >`
      SELECT "orderGid", "convertedAt", "createdAt", "documentNumber", sequence
      FROM "OrderPackingSlipStatus"
      WHERE shop = ${shop}
        AND "orderGid" IN (${Prisma.join(orderGids)})
    `;
    for (const row of rows) {
      map.set(row.orderGid, {
        orderGid: row.orderGid,
        convertedAt: row.convertedAt,
        createdAt: row.createdAt,
        documentNumber: row.documentNumber,
        sequence: row.sequence,
      });
    }
    return map;
  } catch {
    // Schema without documentNumber yet.
  }

  try {
    const rows = await prisma.$queryRaw<
      Array<{ orderGid: string; convertedAt: Date; createdAt: Date }>
    >`
      SELECT "orderGid", "convertedAt", "createdAt"
      FROM "OrderPackingSlipStatus"
      WHERE shop = ${shop}
        AND "orderGid" IN (${Prisma.join(orderGids)})
    `;
    for (const row of rows) {
      map.set(row.orderGid, {
        orderGid: row.orderGid,
        convertedAt: row.convertedAt,
        createdAt: row.createdAt,
        documentNumber: null,
        sequence: null,
      });
    }
  } catch {
    // ignore
  }
  return map;
}

/** All packing-slip meta for this shop (newest converted first). */
export async function getAllPackingSlipMeta(
  shop: string,
): Promise<Map<string, PackingSlipOrderMeta>> {
  const map = new Map<string, PackingSlipOrderMeta>();
  try {
    const rows = await prisma.$queryRaw<
      Array<{
        orderGid: string;
        convertedAt: Date;
        createdAt: Date;
        documentNumber: string | null;
        sequence: number | null;
      }>
    >`
      SELECT "orderGid", "convertedAt", "createdAt", "documentNumber", sequence
      FROM "OrderPackingSlipStatus"
      WHERE shop = ${shop}
      ORDER BY "convertedAt" DESC
    `;
    for (const row of rows) {
      map.set(row.orderGid, {
        orderGid: row.orderGid,
        convertedAt: row.convertedAt,
        createdAt: row.createdAt,
        documentNumber: row.documentNumber,
        sequence: row.sequence,
      });
    }
  } catch {
    // Schema without documentNumber yet.
  }
  return map;
}

/** Batch lookup: which order GIDs have a packing slip for this shop. */
export async function getPackingSlipOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Set<string>> {
  const marked = new Set<string>();
  if (orderGids.length === 0) return marked;

  if (hasPackingSlipDelegate()) {
    const rows = await prisma.orderPackingSlipStatus.findMany({
      where: {
        shop,
        orderGid: { in: orderGids },
      },
      select: { orderGid: true },
    });
    for (const row of rows) marked.add(row.orderGid);
    return marked;
  }

  const rows = await prisma.$queryRaw<OrderGidRow[]>`
    SELECT "orderGid"
    FROM "OrderPackingSlipStatus"
    WHERE shop = ${shop}
      AND "orderGid" IN (${Prisma.join(orderGids)})
  `;
  for (const row of rows) marked.add(row.orderGid);
  return marked;
}

/**
 * Ensure every packing-slip order has a PS- document number.
 * Allocates missing numbers in convertedAt order (stable backfill).
 */
export async function ensurePackingSlipDocumentNumbers(
  shop: string,
  orderGids: string[],
): Promise<Map<string, string>> {
  const numbers = new Map<string, string>();
  if (orderGids.length === 0) return numbers;

  const meta = await getPackingSlipMetaByOrderGids(shop, orderGids);
  const series = await loadNumberSeriesEntryForShop(shop, "packing-slip");
  const missing = orderGids.filter((gid) => {
    const row = meta.get(gid);
    return row && !row.documentNumber;
  });

  for (const [gid, row] of meta) {
    if (row.documentNumber) numbers.set(gid, row.documentNumber);
  }

  missing.sort((a, b) => {
    const aAt = meta.get(a)?.convertedAt?.getTime() ?? 0;
    const bAt = meta.get(b)?.convertedAt?.getTime() ?? 0;
    return aAt - bAt;
  });

  const entry = packingSlipSeriesEntry(series);
  for (const [gid, row] of meta) {
    if (row.documentNumber && row.sequence != null) {
      try {
        const ids = await prisma.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM "OrderPackingSlipStatus"
          WHERE shop = ${shop}
            AND "orderGid" = ${gid}
          LIMIT 1
        `;
        if (!ids[0]?.id) continue;
        await prisma.$transaction(async (tx) => {
          await recordExistingDocumentNumber(tx, {
            shop,
            documentType: "packing-slip",
            entry,
            sequence: row.sequence!,
            documentNumber: row.documentNumber!,
            documentId: ids[0]!.id,
            orderGid: gid,
            lifecycleStatus: "issued",
          });
        });
      } catch {
        // Reservation backfill is additive; existing numbers stay unchanged.
      }
    }
  }
  if (missing.length > 0) {
    await withFinancialWrite(shop, "packing-slip-number-ensure", async () => {
      for (const orderGid of missing) {
        const assigned = await prisma.$transaction(async (tx) => {
          const current = await tx.$queryRaw<
            Array<{ id: string; documentNumber: string | null }>
          >`
            SELECT id, "documentNumber"
            FROM "OrderPackingSlipStatus"
            WHERE shop = ${shop}
              AND "orderGid" = ${orderGid}
            LIMIT 1
            FOR UPDATE
          `;
          if (current[0]?.documentNumber) return current[0].documentNumber;
          if (!current[0]) return null;
          const reserved = await reserveDocumentNumber(tx, {
            shop,
            documentType: "packing-slip",
            entry,
            documentId: current[0].id,
            orderGid,
            lifecycleStatus: "issued",
          });
          await tx.$executeRaw`
            UPDATE "OrderPackingSlipStatus"
            SET
              sequence = ${reserved.sequence},
              "documentNumber" = ${reserved.documentNumber},
              "updatedAt" = CURRENT_TIMESTAMP
            WHERE shop = ${shop}
              AND id = ${current[0].id}
              AND "documentNumber" IS NULL
          `;
          return reserved.documentNumber;
        });
        if (assigned) numbers.set(orderGid, assigned);
      }
    });
  }

  return numbers;
}

/** Mark a Shopify order as packing-slip converted and assign PS- number. */
export async function markOrderPackingSlip(shop: string, orderGid: string) {
  return withFinancialWrite(shop, "packing-slip-create", () =>
    markOrderPackingSlipUnlocked(shop, orderGid),
  );
}

async function markOrderPackingSlipUnlocked(shop: string, orderGid: string) {
  const series = await loadNumberSeriesEntryForShop(shop, "packing-slip");

  const existing = await prisma.$queryRaw<
    Array<{ documentNumber: string | null }>
  >`
    SELECT "documentNumber"
    FROM "OrderPackingSlipStatus"
    WHERE shop = ${shop}
      AND "orderGid" = ${orderGid}
    LIMIT 1
  `;

  if (existing[0]?.documentNumber) {
    await prisma.$executeRaw`
      UPDATE "OrderPackingSlipStatus"
      SET "convertedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop} AND "orderGid" = ${orderGid}
    `;
    return existing[0].documentNumber;
  }

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const allocated = await withBoundedDatabaseRetry(() =>
        prisma.$transaction(async (tx) => {
          const current = await tx.$queryRaw<
            Array<{ id: string; documentNumber: string | null }>
          >`
            SELECT id, "documentNumber"
            FROM "OrderPackingSlipStatus"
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
            documentType: "packing-slip",
            entry: packingSlipSeriesEntry(series),
            documentId,
            orderGid,
            lifecycleStatus: "issued",
          });
          if (current[0]) {
            await tx.$executeRaw`
              UPDATE "OrderPackingSlipStatus"
              SET
                sequence = ${reserved.sequence},
                "documentNumber" = ${reserved.documentNumber},
                "convertedAt" = CURRENT_TIMESTAMP,
                "updatedAt" = CURRENT_TIMESTAMP
              WHERE shop = ${shop}
                AND id = ${current[0].id}
            `;
          } else {
            await tx.$executeRaw`
              INSERT INTO "OrderPackingSlipStatus" (
                id, shop, "orderGid", "convertedAt", sequence, "documentNumber",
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
        await raiseNumberSeriesNextSequence(
          shop,
          "packing-slip",
          allocated.sequence + 1,
        );
      }
      return allocated.documentNumber;
    } catch (error) {
      if (isUniqueConflict(error)) continue;
      throw error;
    }
  }

  // Fallback if number columns are missing on older DBs.
  if (hasPackingSlipDelegate()) {
    await prisma.orderPackingSlipStatus.upsert({
      where: {
        shop_orderGid: { shop, orderGid },
      },
      create: {
        shop,
        orderGid,
        convertedAt: new Date(),
      },
      update: {
        convertedAt: new Date(),
      },
    });
    return "";
  }

  await prisma.$executeRaw`
    INSERT INTO "OrderPackingSlipStatus" (id, shop, "orderGid", "convertedAt", "createdAt", "updatedAt")
    VALUES (
      ${randomUUID()},
      ${shop},
      ${orderGid},
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT (shop, "orderGid")
    DO UPDATE SET
      "convertedAt" = CURRENT_TIMESTAMP,
      "updatedAt" = CURRENT_TIMESTAMP
  `;
  return "";
}

/** Remove packing-slip marks for the given orders. */
export async function unmarkOrdersPackingSlip(
  shop: string,
  orderGids: string[],
): Promise<number> {
  return withFinancialWrite(shop, "packing-slip-delete", () =>
    unmarkOrdersPackingSlipUnlocked(shop, orderGids),
  );
}

async function unmarkOrdersPackingSlipUnlocked(
  shop: string,
  orderGids: string[],
): Promise<number> {
  if (orderGids.length === 0) return 0;

  if (hasPackingSlipDelegate()) {
    const result = await prisma.orderPackingSlipStatus.deleteMany({
      where: { shop, orderGid: { in: orderGids } },
    });
    return result.count;
  }

  const result = await prisma.$executeRaw`
    DELETE FROM "OrderPackingSlipStatus"
    WHERE shop = ${shop}
      AND "orderGid" IN (${Prisma.join(orderGids)})
  `;
  return Number(result);
}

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

async function hasReturnNumbersSyncedFlag(shop: string): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<
      Array<{ returnOrderNumbersSyncedAt: Date | null }>
    >`
      SELECT "returnOrderNumbersSyncedAt"
      FROM "ShopSettings"
      WHERE shop = ${shop}
      LIMIT 1
    `;
    return Boolean(rows[0]?.returnOrderNumbersSyncedAt);
  } catch {
    return false;
  }
}

type OrderGidRow = { orderGid: string };

export type ReturnOrderMeta = {
  orderGid: string;
  convertedAt: Date;
  createdAt: Date;
  documentNumber: string | null;
  sequence: number | null;
};

function hasReturnDelegate() {
  return (
    typeof (prisma as { orderReturnStatus?: unknown })
      .orderReturnStatus === "object"
  );
}

function returnSeriesEntry(entry: NumberSeriesEntry): NumberSeriesEntry {
  return normalizeNumberSeriesEntry(entry, {
    prefix: "RET-",
    startingNumber: "0001",
    suffix: "",
  });
}

/** Public: last allocated return sequence for Settings Transaction numbers. */
export async function getLastReturnAllocatedSequence(
  shop: string,
): Promise<number | null> {
  return getLastReturnSequence(shop);
}

async function getLastReturnSequence(
  shop: string,
): Promise<number | null> {
  const { persistRecoveredDocumentFloor } = await import(
    "./transaction-number.server"
  );
  const series = returnSeriesEntry(
    await loadNumberSeriesEntryForShop(shop, "return"),
  );
  const recovered = await persistRecoveredDocumentFloor(shop, "return", series);
  const maxRows = await prisma.$queryRaw<Array<{ maxSeq: number | null }>>`
    SELECT MAX(sequence) AS "maxSeq"
    FROM "OrderReturnStatus"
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

/** All return order GIDs for this shop (newest first). */
export async function getAllReturnOrderGids(
  shop: string,
): Promise<string[]> {
  try {
    if (hasReturnDelegate()) {
      const rows = await prisma.orderReturnStatus.findMany({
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
      FROM "OrderReturnStatus"
      WHERE shop = ${shop}
      ORDER BY "convertedAt" DESC
    `;
    return rows.map((row) => row.orderGid);
  } catch {
    return [];
  }
}

/** Batch meta for returns (sort / list / numbers). */
export async function getReturnMetaByOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Map<string, ReturnOrderMeta>> {
  const map = new Map<string, ReturnOrderMeta>();
  if (orderGids.length === 0) return map;

  try {
    if (hasReturnDelegate()) {
      const rows = await prisma.orderReturnStatus.findMany({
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
      FROM "OrderReturnStatus"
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
      FROM "OrderReturnStatus"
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

/** All return meta for this shop (newest converted first). */
export async function getAllReturnMeta(
  shop: string,
): Promise<Map<string, ReturnOrderMeta>> {
  const map = new Map<string, ReturnOrderMeta>();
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
      FROM "OrderReturnStatus"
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

/** Batch lookup: which order GIDs have a return for this shop. */
export async function getReturnOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Set<string>> {
  const marked = new Set<string>();
  if (orderGids.length === 0) return marked;

  if (hasReturnDelegate()) {
    const rows = await prisma.orderReturnStatus.findMany({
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
    FROM "OrderReturnStatus"
    WHERE shop = ${shop}
      AND "orderGid" IN (${Prisma.join(orderGids)})
  `;
  for (const row of rows) marked.add(row.orderGid);
  return marked;
}

/**
 * Ensure every return order has a RET- document number.
 * Allocates missing numbers in convertedAt order (stable backfill).
 * No-op until Settings → Return order sync has run.
 */
export async function ensureReturnDocumentNumbers(
  shop: string,
  orderGids: string[],
): Promise<Map<string, string>> {
  const numbers = new Map<string, string>();
  if (orderGids.length === 0) return numbers;

  const meta = await getReturnMetaByOrderGids(shop, orderGids);
  for (const [gid, row] of meta) {
    if (row.documentNumber) numbers.set(gid, row.documentNumber);
  }

  if (!(await hasReturnNumbersSyncedFlag(shop))) {
    return numbers;
  }

  const series = await loadNumberSeriesEntryForShop(shop, "return");
  const missing = orderGids.filter((gid) => {
    const row = meta.get(gid);
    return row && !row.documentNumber;
  });

  missing.sort((a, b) => {
    const aAt = meta.get(a)?.convertedAt?.getTime() ?? 0;
    const bAt = meta.get(b)?.convertedAt?.getTime() ?? 0;
    return aAt - bAt;
  });

  const entry = returnSeriesEntry(series);
  for (const [gid, row] of meta) {
    if (row.documentNumber && row.sequence != null) {
      try {
        const ids = await prisma.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM "OrderReturnStatus"
          WHERE shop = ${shop}
            AND "orderGid" = ${gid}
          LIMIT 1
        `;
        if (!ids[0]?.id) continue;
        await prisma.$transaction(async (tx) => {
          await recordExistingDocumentNumber(tx, {
            shop,
            documentType: "return",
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
    await withFinancialWrite(shop, "return-number-ensure", async () => {
      for (const orderGid of missing) {
        const assigned = await prisma.$transaction(async (tx) => {
          const current = await tx.$queryRaw<
            Array<{ id: string; documentNumber: string | null }>
          >`
            SELECT id, "documentNumber"
            FROM "OrderReturnStatus"
            WHERE shop = ${shop}
              AND "orderGid" = ${orderGid}
            LIMIT 1
            FOR UPDATE
          `;
          if (current[0]?.documentNumber) return current[0].documentNumber;
          if (!current[0]) return null;
          const reserved = await reserveDocumentNumber(tx, {
            shop,
            documentType: "return",
            entry,
            documentId: current[0].id,
            orderGid,
            lifecycleStatus: "issued",
          });
          await tx.$executeRaw`
            UPDATE "OrderReturnStatus"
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

/** Mark a Shopify order as return; assign RET- only after merchant Sync. */
export async function markOrderReturn(shop: string, orderGid: string) {
  return withFinancialWrite(shop, "return-create", () =>
    markOrderReturnUnlocked(shop, orderGid),
  );
}

async function markOrderReturnUnlocked(shop: string, orderGid: string) {
  const existing = await prisma.$queryRaw<
    Array<{ documentNumber: string | null }>
  >`
    SELECT "documentNumber"
    FROM "OrderReturnStatus"
    WHERE shop = ${shop}
      AND "orderGid" = ${orderGid}
    LIMIT 1
  `;

  if (existing[0]?.documentNumber) {
    await prisma.$executeRaw`
      UPDATE "OrderReturnStatus"
      SET "convertedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop} AND "orderGid" = ${orderGid}
    `;
    return existing[0].documentNumber;
  }

  // Before Settings → Return order sync: keep the order on the Return list
  // without inventing RET- numbers (same pattern as Draft before Draft sync).
  if (!(await hasReturnNumbersSyncedFlag(shop))) {
    if (existing[0]) {
      await prisma.$executeRaw`
        UPDATE "OrderReturnStatus"
        SET "convertedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
        WHERE shop = ${shop} AND "orderGid" = ${orderGid}
      `;
      return "";
    }
    await prisma.$executeRaw`
      INSERT INTO "OrderReturnStatus" (
        id, shop, "orderGid", "convertedAt", sequence, "documentNumber",
        "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${shop},
        ${orderGid},
        CURRENT_TIMESTAMP,
        NULL,
        NULL,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (shop, "orderGid") DO UPDATE SET
        "convertedAt" = CURRENT_TIMESTAMP,
        "updatedAt" = CURRENT_TIMESTAMP
    `;
    return "";
  }

  const series = await loadNumberSeriesEntryForShop(shop, "return");

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const allocated = await withBoundedDatabaseRetry(() =>
        prisma.$transaction(async (tx) => {
          const current = await tx.$queryRaw<
            Array<{ id: string; documentNumber: string | null }>
          >`
            SELECT id, "documentNumber"
            FROM "OrderReturnStatus"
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
            documentType: "return",
            entry: returnSeriesEntry(series),
            documentId,
            orderGid,
            lifecycleStatus: "issued",
          });
          if (current[0]) {
            await tx.$executeRaw`
              UPDATE "OrderReturnStatus"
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
              INSERT INTO "OrderReturnStatus" (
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
        await raiseNumberSeriesNextSequence(shop, "return", allocated.sequence + 1);
      }
      return allocated.documentNumber;
    } catch (error) {
      if (isUniqueConflict(error)) continue;
      throw error;
    }
  }

  // Fallback if number columns are missing on older DBs.
  if (hasReturnDelegate()) {
    await prisma.orderReturnStatus.upsert({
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
    INSERT INTO "OrderReturnStatus" (id, shop, "orderGid", "convertedAt", "createdAt", "updatedAt")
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

/** Remove return marks for the given orders. */
export async function unmarkOrdersReturn(
  shop: string,
  orderGids: string[],
): Promise<number> {
  return withFinancialWrite(shop, "return-delete", () =>
    unmarkOrdersReturnUnlocked(shop, orderGids),
  );
}

async function unmarkOrdersReturnUnlocked(
  shop: string,
  orderGids: string[],
): Promise<number> {
  if (orderGids.length === 0) return 0;

  if (hasReturnDelegate()) {
    const result = await prisma.orderReturnStatus.deleteMany({
      where: { shop, orderGid: { in: orderGids } },
    });
    return result.count;
  }

  const result = await prisma.$executeRaw`
    DELETE FROM "OrderReturnStatus"
    WHERE shop = ${shop}
      AND "orderGid" IN (${Prisma.join(orderGids)})
  `;
  return Number(result);
}

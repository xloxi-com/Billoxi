import { createHash } from "node:crypto";

import prisma from "./db.server";

/**
 * Cross-isolate Sales Order list revision.
 *
 * Webhooks land on one Vercel isolate; in-memory listCache clears only there.
 * This shared counter lives in Postgres (one DocumentEventLog row per shop) so
 * any isolate can detect invalidation and skip stale list cache entries.
 *
 * Action `so-list-rev` is not a merchant event-log action and is filtered out
 * of the home activity UI.
 */
export const SALES_ORDER_LIST_REVISION_ACTION = "so-list-rev";

const memoryRevision = new Map<string, number>();
const MAX_MEMORY = 2000;

function revisionRowId(shop: string): string {
  const digest = createHash("sha256").update(shop).digest("hex").slice(0, 24);
  return `solr_${digest}`;
}

function remember(shop: string, revision: number) {
  memoryRevision.set(shop, revision);
  while (memoryRevision.size > MAX_MEMORY) {
    const oldest = memoryRevision.keys().next().value;
    if (oldest === undefined) break;
    memoryRevision.delete(oldest);
  }
}

export function currentSalesOrderListRevisionMemory(shop: string): number {
  return memoryRevision.get(shop) ?? 0;
}

export function resetSalesOrderListRevisionMemoryForTests() {
  memoryRevision.clear();
}

/**
 * Bump the shared shop list revision. Concurrent webhooks are atomic via
 * INSERT … ON CONFLICT and keep the monotonic max revision (never lose a
 * higher value to a late writer).
 */
export async function bumpSalesOrderListRevision(shop: string): Promise<number> {
  const trimmed = shop.trim();
  if (!trimmed) return 0;

  const id = revisionRowId(trimmed);
  const next = Date.now();
  try {
    const rows = await prisma.$queryRaw<Array<{ message: string | null }>>`
      INSERT INTO "DocumentEventLog" (
        id, shop, action, count, message, "createdAt"
      ) VALUES (
        ${id},
        ${trimmed},
        ${SALES_ORDER_LIST_REVISION_ACTION},
        1,
        ${String(next)},
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (id) DO UPDATE SET
        message = CASE
          WHEN COALESCE(NULLIF(EXCLUDED.message, '')::bigint, 0)
            > COALESCE(NULLIF("DocumentEventLog".message, '')::bigint, 0)
          THEN EXCLUDED.message
          ELSE "DocumentEventLog".message
        END,
        count = "DocumentEventLog".count + 1,
        "createdAt" = CURRENT_TIMESTAMP,
        shop = EXCLUDED.shop
      RETURNING message
    `;
    const stored = Number(rows[0]?.message || next);
    const revision =
      Number.isFinite(stored) && stored > 0 ? stored : next;
    remember(trimmed, revision);
    return revision;
  } catch (error) {
    // Fail open for local/unit paths without the table; still bump memory so
    // the receiving isolate does not keep serving its own stale list cache.
    console.warn("[so-list-revision] bump failed; using memory only", error);
    remember(trimmed, next);
    return next;
  }
}

/**
 * Read the shared revision. Prefers DB; falls back to isolate memory.
 */
export async function readSalesOrderListRevision(shop: string): Promise<number> {
  const trimmed = shop.trim();
  if (!trimmed) return 0;

  try {
    const rows = await prisma.$queryRaw<Array<{ message: string | null }>>`
      SELECT message
      FROM "DocumentEventLog"
      WHERE id = ${revisionRowId(trimmed)}
        AND shop = ${trimmed}
        AND action = ${SALES_ORDER_LIST_REVISION_ACTION}
      LIMIT 1
    `;
    const parsed = Number(rows[0]?.message || "");
    if (Number.isFinite(parsed) && parsed > 0) {
      const mem = memoryRevision.get(trimmed) ?? 0;
      const best = Math.max(parsed, mem);
      remember(trimmed, best);
      return best;
    }
  } catch (error) {
    console.warn("[so-list-revision] read failed; using memory only", error);
  }

  return memoryRevision.get(trimmed) ?? 0;
}

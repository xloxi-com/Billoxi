import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  invoiceSnapshotBelongsTo,
  parseInvoiceFinancialSnapshot,
  type InvoiceFinancialSnapshot,
} from "./invoice-financial-snapshot";

function isMissingSnapshotColumnError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /column .*financialSnapshot.* does not exist/i.test(message) ||
    /column .*snapshotCapturedAt.* does not exist/i.test(message) ||
    /\b42703\b/.test(message)
  );
}

export async function loadInvoiceFinancialSnapshot(
  shop: string,
  orderGid: string,
  invoiceId?: string | null,
): Promise<InvoiceFinancialSnapshot | null> {
  try {
    const rows = invoiceId
      ? await prisma.$queryRaw<Array<{ financialSnapshot: unknown }>>`
          SELECT "financialSnapshot"
          FROM "OrderInvoiceStatus"
          WHERE shop = ${shop}
            AND id = ${invoiceId}
            AND "orderGid" = ${orderGid}
          LIMIT 1
        `
      : await prisma.$queryRaw<Array<{ financialSnapshot: unknown }>>`
          SELECT "financialSnapshot"
          FROM "OrderInvoiceStatus"
          WHERE shop = ${shop}
            AND "orderGid" = ${orderGid}
          ORDER BY
            CASE WHEN "archivedAt" IS NULL THEN 0 ELSE 1 END,
            CASE
              WHEN "voidedAt" IS NULL
                AND COALESCE("lifecycleStatus", 'issued') = 'issued'
              THEN 0
              ELSE 1
            END,
            "invoicedAt" ASC
          LIMIT 1
        `;
    const snapshot = parseInvoiceFinancialSnapshot(rows[0]?.financialSnapshot);
    if (!snapshot) return null;
    if (!invoiceSnapshotBelongsTo(snapshot, shop, orderGid)) return null;
    return snapshot;
  } catch (error) {
    if (isMissingSnapshotColumnError(error)) return null;
    throw error;
  }
}

export async function loadInvoiceFinancialSnapshots(
  shop: string,
  orderGids: string[],
): Promise<Map<string, InvoiceFinancialSnapshot>> {
  const snapshots = new Map<string, InvoiceFinancialSnapshot>();
  if (orderGids.length === 0) return snapshots;
  try {
    const rows = await prisma.$queryRaw<
      Array<{ orderGid: string; financialSnapshot: unknown }>
    >`
      SELECT "orderGid", "financialSnapshot"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
        AND "orderGid" IN (${Prisma.join(orderGids)})
        AND "financialSnapshot" IS NOT NULL
        AND "archivedAt" IS NULL
      ORDER BY
        CASE
          WHEN "voidedAt" IS NULL
            AND COALESCE("lifecycleStatus", 'issued') = 'issued'
          THEN 0
          ELSE 1
        END,
        "invoicedAt" DESC
    `;
    for (const row of rows) {
      if (snapshots.has(row.orderGid)) continue;
      const snapshot = parseInvoiceFinancialSnapshot(row.financialSnapshot);
      if (snapshot && invoiceSnapshotBelongsTo(snapshot, shop, row.orderGid)) {
        snapshots.set(row.orderGid, snapshot);
      }
    }
  } catch (error) {
    if (!isMissingSnapshotColumnError(error)) throw error;
  }
  return snapshots;
}

/** Persist a snapshot only when the invoice has none. Never overwrite. */
export async function saveInvoiceFinancialSnapshotIfAbsent(
  shop: string,
  orderGid: string,
  snapshot: InvoiceFinancialSnapshot,
): Promise<boolean> {
  const payload = JSON.stringify(snapshot);
  try {
    const updated = await prisma.$executeRaw`
      UPDATE "OrderInvoiceStatus"
      SET
        "financialSnapshot" = ${payload}::jsonb,
        "snapshotCapturedAt" = CURRENT_TIMESTAMP,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop}
        AND "orderGid" = ${orderGid}
        AND "financialSnapshot" IS NULL
    `;
    return Number(updated) > 0;
  } catch (error) {
    if (isMissingSnapshotColumnError(error)) {
      throw new Error(
        "Invoice snapshot columns are missing. Apply the additive invoice snapshot migration before issuing new invoices.",
      );
    }
    throw error;
  }
}

export async function invoiceSnapshotStoreReady(): Promise<boolean> {
  try {
    await prisma.$queryRaw`
      SELECT "financialSnapshot"
      FROM "OrderInvoiceStatus"
      LIMIT 1
    `;
    return true;
  } catch (error) {
    if (isMissingSnapshotColumnError(error)) return false;
    throw error;
  }
}

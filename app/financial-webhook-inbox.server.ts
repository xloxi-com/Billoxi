import { randomUUID } from "node:crypto";

import prisma from "./db.server";
import {
  FinancialMaintenanceError,
  financialWritesArePaused,
  getFinancialMaintenanceMode,
} from "./financial-maintenance.server";
import { getInvoicedMetaByOrderGids } from "./order-invoice-status.server";
import {
  loadInvoiceSettingsForShop,
  loadNumberSeriesEntryForShop,
  loadSelectedTemplateForShop,
} from "./shop-settings.server";
import { numberingFromSeries } from "./number-series";
import { resolveSalesOrderTemplateId } from "./sales-order-ids";
import {
  allocateSalesOrderDocumentNumber,
  hasCompletedSalesOrderNumberSync,
} from "./sales-order-number.server";

export const FINANCIAL_WEBHOOK_TOPICS = new Set([
  "orders/create",
  "orders/paid",
  "orders/cancelled",
  "refunds/create",
  "returns/approve",
  "returns/request",
]);

const MAX_ATTEMPTS = 5;
const STALE_PROCESSING_MS = 2 * 60 * 1000;

export type FinancialWebhookRecord = {
  id: string;
  shop: string;
  topic: string;
  webhookId: string;
  eventId: string | null;
  orderGid: string | null;
  detail: string | null;
  status: string;
  attempts: number;
};

function isMissingInboxRelation(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /relation .*FinancialWebhookInbox.* does not exist|42P01/i.test(message);
}

export function financialWebhookIdentity(request: Request) {
  return {
    webhookId:
      request.headers.get("X-Shopify-Webhook-Id") ||
      request.headers.get("X-Shopify-Event-Id") ||
      "",
    eventId: request.headers.get("X-Shopify-Event-Id"),
  };
}

export async function persistFinancialWebhookEvent(args: {
  shop: string;
  topic: string;
  webhookId: string;
  eventId?: string | null;
  orderGid?: string | null;
  detail?: string | null;
}): Promise<{ stored: boolean; duplicate: boolean; id: string | null }> {
  const webhookId = args.webhookId.trim();
  if (!args.shop.trim() || !webhookId) {
    throw new Error("Financial webhook identity is required");
  }
  const id = randomUUID();
  try {
    const inserted = await prisma.$executeRaw`
      INSERT INTO "FinancialWebhookInbox" (
        id, shop, topic, "webhookId", "eventId", "orderGid", detail,
        status, attempts, "createdAt", "updatedAt"
      )
      VALUES (
        ${id},
        ${args.shop},
        ${args.topic},
        ${webhookId},
        ${args.eventId ?? null},
        ${args.orderGid ?? null},
        ${args.detail ?? null},
        'pending',
        0,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (shop, "webhookId") DO NOTHING
    `;
    if (Number(inserted) > 0) {
      return { stored: true, duplicate: false, id };
    }
    return { stored: true, duplicate: true, id: null };
  } catch (error) {
    if (isMissingInboxRelation(error)) {
      throw new FinancialMaintenanceError(
        "Financial webhook inbox is unavailable. The event was not discarded.",
      );
    }
    throw error;
  }
}

export async function holdFinancialWebhookIfPaused(args: {
  request: Request;
  shop: string;
  topic: string;
  orderGid?: string | null;
  detail?: string | null;
}): Promise<boolean> {
  const mode = await getFinancialMaintenanceMode();
  if (!financialWritesArePaused(mode)) return false;
  const identity = financialWebhookIdentity(args.request);
  if (!identity.webhookId) {
    throw new FinancialMaintenanceError(
      "Financial webhook identity is missing. The event was not discarded.",
    );
  }
  await persistFinancialWebhookEvent({
    shop: args.shop,
    topic: args.topic,
    webhookId: identity.webhookId,
    eventId: identity.eventId,
    orderGid: args.orderGid,
    detail: args.detail,
  });
  return true;
}

async function recoverStaleProcessing() {
  const staleBefore = new Date(Date.now() - STALE_PROCESSING_MS);
  await prisma.$executeRaw`
    UPDATE "FinancialWebhookInbox"
    SET status = 'pending', "updatedAt" = CURRENT_TIMESTAMP
    WHERE status = 'processing'
      AND "updatedAt" < ${staleBefore}
  `;
}

async function claimNextPending(limit: number): Promise<FinancialWebhookRecord[]> {
  const claimed: FinancialWebhookRecord[] = [];
  for (let i = 0; i < limit; i += 1) {
    const rows = await prisma.$queryRaw<FinancialWebhookRecord[]>`
      UPDATE "FinancialWebhookInbox"
      SET
        status = 'processing',
        attempts = attempts + 1,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE id = (
        SELECT id
        FROM "FinancialWebhookInbox"
        WHERE status IN ('pending', 'failed')
          AND attempts < ${MAX_ATTEMPTS}
        ORDER BY "createdAt" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, shop, topic, "webhookId", "eventId", "orderGid", detail, status, attempts
    `;
    if (!rows[0]) break;
    claimed.push(rows[0]);
  }
  return claimed;
}

async function markInboxStatus(
  id: string,
  status: "completed" | "failed" | "pending",
  lastError?: string | null,
) {
  await prisma.$executeRaw`
    UPDATE "FinancialWebhookInbox"
    SET
      status = ${status},
      "lastError" = ${lastError ?? null},
      "updatedAt" = CURRENT_TIMESTAMP,
      "processedAt" = CASE
        WHEN ${status} = 'completed' THEN CURRENT_TIMESTAMP
        ELSE "processedAt"
      END
    WHERE id = ${id}
  `;
}

async function replayOne(record: FinancialWebhookRecord) {
  if (!record.orderGid) {
    await markInboxStatus(record.id, "completed");
    return;
  }
  if (record.topic === "orders/create") {
    const series = await loadNumberSeriesEntryForShop(record.shop, "sales-order");
    if (series.entryMode === "manual") {
      await markInboxStatus(record.id, "completed");
      return;
    }
    if (!(await hasCompletedSalesOrderNumberSync(record.shop))) {
      await markInboxStatus(record.id, "completed");
      return;
    }
    const selected = await loadSelectedTemplateForShop(record.shop, "sales-order");
    await allocateSalesOrderDocumentNumber(
      record.shop,
      resolveSalesOrderTemplateId(selected),
      record.orderGid,
      numberingFromSeries(series),
    );
    await markInboxStatus(record.id, "completed");
    return;
  }
  if (record.topic === "orders/paid") {
    const settings = await loadInvoiceSettingsForShop(record.shop);
    if (!settings.autoOnPaid) {
      await markInboxStatus(record.id, "completed");
      return;
    }
    const existing = await getInvoicedMetaByOrderGids(record.shop, [
      record.orderGid,
    ]);
    if (existing.get(record.orderGid)?.documentNumber) {
      await markInboxStatus(record.id, "completed");
      return;
    }
    const { shopHasCapability } = await import("./plan-access.server");
    if (!(await shopHasCapability(record.shop, "autoInvoice"))) {
      await markInboxStatus(record.id, "completed");
      return;
    }
    const { unauthenticated } = await import("./shopify.server");
    const { issueInvoiceFromCurrentSalesOrder } = await import(
      "./invoice-issuance.server"
    );
    const { admin } = await unauthenticated.admin(record.shop);
    await issueInvoiceFromCurrentSalesOrder({
      admin,
      shop: record.shop,
      orderGid: record.orderGid,
    });
    await markInboxStatus(record.id, "completed");
    return;
  }
  if (record.topic === "orders/cancelled") {
    const { maybeAutoCreateCreditNote } = await import(
      "./auto-credit-note.server"
    );
    await maybeAutoCreateCreditNote(
      record.shop,
      record.orderGid,
      "cancel",
      "Order cancelled",
    );
    await markInboxStatus(record.id, "completed");
    return;
  }
  if (record.topic === "refunds/create") {
    const { maybeAutoCreateCreditNote } = await import(
      "./auto-credit-note.server"
    );
    const trigger =
      record.detail === "partial-refund" ? "partial-refund" : "refund";
    await maybeAutoCreateCreditNote(
      record.shop,
      record.orderGid,
      trigger,
      trigger === "partial-refund" ? "Partial refund" : "Full refund",
    );
    await markInboxStatus(record.id, "completed");
    return;
  }
  if (record.topic === "returns/approve" || record.topic === "returns/request") {
    const { unauthenticated } = await import("./shopify.server");
    const { ensureReturnFromShopifyEvent } = await import(
      "./shopify-returns.server"
    );
    const { admin } = await unauthenticated.admin(record.shop);
    await ensureReturnFromShopifyEvent(record.shop, admin, {
      order_id: record.orderGid.replace(/^gid:\/\/shopify\/Order\//, ""),
    });
    await markInboxStatus(record.id, "completed");
    return;
  }
  await markInboxStatus(record.id, "completed");
}

export async function replayPendingFinancialWebhooks(options?: {
  limit?: number;
}): Promise<{ processed: number; failed: number; remaining: number }> {
  const mode = await getFinancialMaintenanceMode();
  if (financialWritesArePaused(mode)) {
    throw new FinancialMaintenanceError(
      "Financial writes are still paused. Webhook replay was not started.",
    );
  }
  await recoverStaleProcessing();
  const claimed = await claimNextPending(options?.limit ?? 25);
  let processed = 0;
  let failed = 0;
  for (const record of claimed) {
    try {
      await replayOne(record);
      processed += 1;
    } catch (error) {
      failed += 1;
      const message =
        error instanceof Error ? error.message.slice(0, 180) : "replay failed";
      await markInboxStatus(
        record.id,
        record.attempts >= MAX_ATTEMPTS ? "failed" : "pending",
        message,
      );
    }
  }
  const remainingRows = await prisma.$queryRaw<Array<{ count: number }>>`
    SELECT COUNT(*)::int AS count
    FROM "FinancialWebhookInbox"
    WHERE status IN ('pending', 'processing', 'failed')
  `;
  return {
    processed,
    failed,
    remaining: remainingRows[0]?.count ?? 0,
  };
}

export async function maybeReplayPendingFinancialWebhooks(options?: {
  limit?: number;
}): Promise<void> {
  try {
    const mode = await getFinancialMaintenanceMode();
    if (financialWritesArePaused(mode)) return;
    const pending = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM "FinancialWebhookInbox"
      WHERE status IN ('pending', 'failed')
      LIMIT 1
    `;
    if (!pending[0]) return;
    await replayPendingFinancialWebhooks({ limit: options?.limit ?? 10 });
  } catch (error) {
    if (error instanceof FinancialMaintenanceError) return;
    const message = error instanceof Error ? error.message : String(error);
    if (/relation .*FinancialWebhookInbox.* does not exist|42P01/i.test(message)) {
      return;
    }
    throw error;
  }
}

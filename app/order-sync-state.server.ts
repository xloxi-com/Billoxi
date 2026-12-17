/**
 * Per-isolate generation and webhook-id state.
 *
 * Cloudflare Workers do not share memory across isolates, so current Sales
 * Order document reads stay network-fresh. Generation still prevents an
 * in-flight fetch from repopulating this isolate's cache after invalidation.
 */

type OrderSyncRecord = {
  generation: number;
  lastTriggeredAt: number;
};

const orderSync = new Map<string, OrderSyncRecord>();
const seenWebhookIds = new Map<string, number>();
const WEBHOOK_ID_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_WEBHOOK_IDS = 2000;
const MAX_ORDER_SYNC_RECORDS = 2000;

function orderKey(shop: string, orderGid: string) {
  return `${shop}|${orderGid}`;
}

function pruneWebhookIds(now: number) {
  for (const [id, expires] of seenWebhookIds) {
    if (expires <= now) seenWebhookIds.delete(id);
  }
  while (seenWebhookIds.size > MAX_WEBHOOK_IDS) {
    const oldest = seenWebhookIds.keys().next().value;
    if (oldest === undefined) break;
    seenWebhookIds.delete(oldest);
  }
}

function pruneOrderSync() {
  while (orderSync.size > MAX_ORDER_SYNC_RECORDS) {
    const oldest = orderSync.keys().next().value;
    if (oldest === undefined) break;
    orderSync.delete(oldest);
  }
}

export function currentOrderGeneration(shop: string, orderGid: string): number {
  return orderSync.get(orderKey(shop, orderGid))?.generation ?? 0;
}

export function bumpOrderGeneration(
  shop: string,
  orderGid: string,
  triggeredAt?: string | null,
): number {
  const key = orderKey(shop, orderGid);
  const current = orderSync.get(key) ?? { generation: 0, lastTriggeredAt: 0 };
  const triggeredMs = triggeredAt ? Date.parse(triggeredAt) : Number.NaN;
  if (Number.isFinite(triggeredMs) && triggeredMs < current.lastTriggeredAt) {
    // Out-of-order delivery: still invalidate, but keep the newer timestamp.
    const next = { ...current, generation: current.generation + 1 };
    orderSync.set(key, next);
    pruneOrderSync();
    return next.generation;
  }
  const next = {
    generation: current.generation + 1,
    lastTriggeredAt: Number.isFinite(triggeredMs)
      ? triggeredMs
      : current.lastTriggeredAt,
  };
  orderSync.set(key, next);
  pruneOrderSync();
  return next.generation;
}

export function rememberWebhookDelivery(webhookId: string | null): boolean {
  if (!webhookId) return true;
  const now = Date.now();
  pruneWebhookIds(now);
  if (seenWebhookIds.has(webhookId)) return false;
  seenWebhookIds.set(webhookId, now + WEBHOOK_ID_TTL_MS);
  return true;
}

export function resetOrderSyncStateForTests() {
  orderSync.clear();
  seenWebhookIds.clear();
}

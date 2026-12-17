import { invalidateSalesOrderDocumentCache } from "./sales-order-document.server";
import { invalidateSalesOrdersCacheShared } from "./sales-orders.server";
import {
  bumpOrderGeneration,
  rememberWebhookDelivery,
} from "./order-sync-state.server";

/**
 * Webhooks are invalidation signals only. They never reconstruct quantities
 * or totals from edit deltas.
 *
 * Awaits the shared list revision bump so a subsequent list load on another
 * Vercel isolate cannot keep a warm Sales Order list after invalidation.
 */
export async function invalidateCurrentOrderViews(
  shop: string,
  orderGid: string,
  triggeredAt?: string | null,
): Promise<number> {
  bumpOrderGeneration(shop, orderGid, triggeredAt);
  invalidateSalesOrderDocumentCache(shop, orderGid);
  return invalidateSalesOrdersCacheShared(shop);
}

export function shouldProcessWebhookDelivery(
  webhookId: string | null,
): boolean {
  return rememberWebhookDelivery(webhookId);
}

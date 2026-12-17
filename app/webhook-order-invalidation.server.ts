import { invalidateSalesOrderDocumentCache } from "./sales-order-document.server";
import { invalidateSalesOrdersCache } from "./sales-orders.server";
import {
  bumpOrderGeneration,
  rememberWebhookDelivery,
} from "./order-sync-state.server";

/**
 * Webhooks are invalidation signals only. They never reconstruct quantities
 * or totals from edit deltas.
 */
export function invalidateCurrentOrderViews(
  shop: string,
  orderGid: string,
  triggeredAt?: string | null,
) {
  bumpOrderGeneration(shop, orderGid, triggeredAt);
  invalidateSalesOrderDocumentCache(shop, orderGid);
  invalidateSalesOrdersCache(shop);
}

export function shouldProcessWebhookDelivery(
  webhookId: string | null,
): boolean {
  return rememberWebhookDelivery(webhookId);
}

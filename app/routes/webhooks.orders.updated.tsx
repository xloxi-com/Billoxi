import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { assertValidShopifyWebhookHmac } from "../webhook-hmac.server";
import {
  orderGidFromOrdersUpdatedPayload,
  orderGidFromOrdersUpdatedRawBody,
  shopDomainFromWebhook,
} from "../webhook-order-events";
import {
  invalidateCurrentOrderViews,
  shouldProcessWebhookDelivery,
} from "../webhook-order-invalidation.server";

/**
 * orders/updated is an invalidation signal. The next current-document read
 * fetches the latest Shopify order; the webhook payload is not used as totals.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const rawBody = await request.clone().text();
  await assertValidShopifyWebhookHmac(request);
  const { shop, topic, payload } = await authenticate.webhook(request);

  const tenantShop = shopDomainFromWebhook(
    request.headers.get("X-Shopify-Shop-Domain"),
    shop,
  );
  if (!tenantShop) {
    console.warn("orders/updated: shop mismatch");
    return new Response(undefined, { status: 401, statusText: "Unauthorized" });
  }

  const webhookId = request.headers.get("X-Shopify-Webhook-Id");
  if (!shouldProcessWebhookDelivery(webhookId)) {
    return new Response();
  }

  const orderGid =
    orderGidFromOrdersUpdatedRawBody(rawBody) ||
    orderGidFromOrdersUpdatedPayload(payload);
  if (!orderGid) {
    console.warn("orders/updated: missing order id", { shop: tenantShop });
    return new Response();
  }

  console.log(`Received ${topic} webhook for ${tenantShop} → ${orderGid}`);
  await invalidateCurrentOrderViews(
    tenantShop,
    orderGid,
    request.headers.get("X-Shopify-Triggered-At"),
  );
  return new Response();
};

import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { assertValidShopifyWebhookHmac } from "../webhook-hmac.server";
import {
  orderGidFromOrdersEditedPayload,
  orderGidFromOrdersEditedRawBody,
  shopDomainFromWebhook,
} from "../webhook-order-events";
import {
  invalidateCurrentOrderViews,
  shouldProcessWebhookDelivery,
} from "../webhook-order-invalidation.server";

/**
 * orders/edited is an edit delta. Invalidate current Sales Order views and
 * re-fetch the full order on the next document read.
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
    console.warn("orders/edited: shop mismatch");
    return new Response(undefined, { status: 401, statusText: "Unauthorized" });
  }

  const webhookId = request.headers.get("X-Shopify-Webhook-Id");
  if (!shouldProcessWebhookDelivery(webhookId)) {
    return new Response();
  }

  const orderGid =
    orderGidFromOrdersEditedRawBody(rawBody) ||
    orderGidFromOrdersEditedPayload(payload);
  if (!orderGid) {
    console.warn("orders/edited: missing order_id", { shop: tenantShop });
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

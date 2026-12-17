import type { ActionFunctionArgs } from "react-router";
import { authenticate, unauthenticated } from "../shopify.server";
import { assertValidShopifyWebhookHmac } from "../webhook-hmac.server";
import { InvoiceIssuanceError } from "../invoice-financial-snapshot";
import { issueInvoiceFromCurrentSalesOrder } from "../invoice-issuance.server";
import { invalidateCurrentOrderViews } from "../webhook-order-invalidation.server";
import { loadInvoiceSettingsForShop } from "../shop-settings.server";
import { shopHasCapability } from "../plan-access.server";

function orderGidFromPaidPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const body = payload as {
    admin_graphql_api_id?: unknown;
    id?: unknown;
  };
  if (
    typeof body.admin_graphql_api_id === "string" &&
    body.admin_graphql_api_id.includes("Order/")
  ) {
    return body.admin_graphql_api_id;
  }
  if (typeof body.id === "number" && Number.isFinite(body.id)) {
    return `gid://shopify/Order/${body.id}`;
  }
  if (typeof body.id === "string" && /^\d+$/.test(body.id)) {
    return `gid://shopify/Order/${body.id}`;
  }
  return null;
}

/**
 * When Shopify marks an order paid, convert it to an invoice automatically
 * (same as manual "Convert to invoice") if Advanced → Invoice → On paid is on.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  await assertValidShopifyWebhookHmac(request);
  const { shop, topic, payload, admin } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  const orderGid = orderGidFromPaidPayload(payload);
  if (!orderGid) {
    console.warn("orders/paid: missing order id", { shop });
    return new Response();
  }
  invalidateCurrentOrderViews(shop, orderGid);

  try {
    if (!(await shopHasCapability(shop, "autoInvoice"))) {
      console.log(`orders/paid: skipped (auto invoice needs PREMIUM) → ${orderGid}`);
      return new Response();
    }

    const settings = await loadInvoiceSettingsForShop(shop);
    if (!settings.autoOnPaid) {
      console.log(`orders/paid: skipped (auto on paid off) → ${orderGid}`);
      return new Response();
    }

    const adminClient =
      admin ?? (await unauthenticated.admin(shop)).admin;
    const documentNumber = await issueInvoiceFromCurrentSalesOrder({
      admin: adminClient,
      shop,
      orderGid,
      automatic: true,
    });
    invalidateCurrentOrderViews(shop, orderGid);
    if (!documentNumber) {
      console.log(
        `orders/paid: skipped deleted invoice recreation → ${orderGid}`,
      );
      return new Response();
    }
    console.log(
      `orders/paid: auto-invoiced ${orderGid} → ${documentNumber || "(existing)"}`,
    );
  } catch (error) {
    if (
      error instanceof InvoiceIssuanceError &&
      error.code === "genuine-deferred-in-test-mode"
    ) {
      // Acknowledge webhook; pending genuine event is preserved for Live Mode.
      console.log(
        `orders/paid: deferred genuine auto-invoice while Test Mode active → ${orderGid}`,
      );
      return new Response();
    }
    console.error("orders/paid: auto-invoice failed", { shop, orderGid, error });
    throw error;
  }

  return new Response();
};

/**
 * Pure webhook identifier helpers.
 *
 * orders/edited is a delta: payload.order_edit.id is the edit ID, and
 * payload.order_edit.order_id is the actual Shopify order ID.
 */

function numericId(value: unknown): string | null {
  if (typeof value === "number") {
    // JSON.parse already lost precision above MAX_SAFE_INTEGER.
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    return String(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return value.trim();
  }
  return null;
}

function extractJsonIntegerStrings(raw: string, key: string): string[] {
  const pattern = new RegExp(`"${key}"\\s*:\\s*"?(?<id>\\d+)"?`, "g");
  const ids: string[] = [];
  for (const match of raw.matchAll(pattern)) {
    const id = match.groups?.id;
    if (id) ids.push(id);
  }
  return ids;
}

export function toShopifyOrderGid(value: unknown): string | null {
  if (typeof value === "string" && value.includes("Order/")) {
    const match = value.trim().match(/gid:\/\/shopify\/Order\/(\d+)/);
    return match ? `gid://shopify/Order/${match[1]}` : null;
  }
  const id = numericId(value);
  return id ? `gid://shopify/Order/${id}` : null;
}

export function orderGidFromOrdersEditedPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const body = payload as {
    order_edit?: { order_id?: unknown; id?: unknown } | null;
    order_id?: unknown;
  };
  const fromEdit = toShopifyOrderGid(body.order_edit?.order_id);
  if (fromEdit) return fromEdit;
  return toShopifyOrderGid(body.order_id);
}

/**
 * Extract IDs from the raw webhook body so integers larger than
 * Number.MAX_SAFE_INTEGER are not corrupted by JSON.parse.
 */
export function orderGidFromOrdersEditedRawBody(rawBody: string): string | null {
  const orderEditMatch = rawBody.match(/"order_edit"\s*:\s*\{/);
  if (orderEditMatch && orderEditMatch.index != null) {
    const fromEdit = extractJsonIntegerStrings(
      rawBody.slice(orderEditMatch.index),
      "order_id",
    )[0];
    if (fromEdit) return toShopifyOrderGid(fromEdit);
  }
  const fallback = extractJsonIntegerStrings(rawBody, "order_id")[0];
  return fallback ? toShopifyOrderGid(fallback) : null;
}

export function orderGidFromOrdersUpdatedRawBody(rawBody: string): string | null {
  const gidMatch = rawBody.match(
    /"admin_graphql_api_id"\s*:\s*"(gid:\/\/shopify\/Order\/\d+)"/,
  );
  if (gidMatch?.[1]) return gidMatch[1];
  const id = extractJsonIntegerStrings(rawBody, "id")[0];
  return id ? toShopifyOrderGid(id) : null;
}

export function orderGidFromOrdersUpdatedPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const body = payload as {
    admin_graphql_api_id?: unknown;
    id?: unknown;
  };
  return (
    toShopifyOrderGid(body.admin_graphql_api_id) || toShopifyOrderGid(body.id)
  );
}

export function shopDomainFromWebhook(
  headerShop: string | null,
  authenticatedShop: string,
): string | null {
  const header = headerShop?.trim().toLowerCase() || "";
  const sessionShop = authenticatedShop.trim().toLowerCase();
  if (!sessionShop) return null;
  if (header && header !== sessionShop) return null;
  return sessionShop;
}

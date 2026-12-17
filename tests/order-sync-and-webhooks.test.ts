import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";

import { resolveDisplayedUnitPrice } from "../app/sales-order-document.ts";
import {
  bumpOrderGeneration,
  currentOrderGeneration,
  rememberWebhookDelivery,
  resetOrderSyncStateForTests,
} from "../app/order-sync-state.server.ts";
import {
  executeAdminGraphql,
  fetchRemainingOrderLineItems,
  ShopifyOrderFetchError,
} from "../app/shopify-order-pagination.server.ts";
import { assertValidShopifyWebhookHmac } from "../app/webhook-hmac.server.ts";
import {
  orderGidFromOrdersEditedPayload,
  orderGidFromOrdersUpdatedPayload,
  shopDomainFromWebhook,
} from "../app/webhook-order-events.ts";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("shopify pagination and fetch errors", () => {
  it("20 fetches more than 100 line items and dedupes by GID", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: `gid://shopify/LineItem/${index + 1}`,
    }));
    const secondPage = [
      { id: "gid://shopify/LineItem/100" },
      { id: "gid://shopify/LineItem/101" },
    ];
    const admin = {
      graphql: async (_query: string, options?: { variables?: Record<string, unknown> }) => {
        if (options?.variables?.after) {
          return jsonResponse(200, {
            data: {
              order: {
                id: "gid://shopify/Order/1",
                updatedAt: "2026-12-16T00:00:00Z",
                lineItems: {
                  nodes: secondPage,
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            },
          });
        }
        throw new Error("unexpected first-page refetch");
      },
    };
    const nodes = await fetchRemainingOrderLineItems(
      admin,
      "gid://shopify/Order/1",
      {
        nodes: firstPage,
        pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
      },
      "2026-12-16T00:00:00Z",
    );
    assert.equal(nodes.length, 101);
    assert.equal(nodes.at(-1)?.id, "gid://shopify/LineItem/101");
  });

  it("21 fails closed when a later page is incomplete", async () => {
    const admin = {
      graphql: async () =>
        jsonResponse(200, {
          data: { order: { id: "gid://shopify/Order/1", updatedAt: "t1" } },
        }),
    };
    await assert.rejects(
      () =>
        fetchRemainingOrderLineItems(
          admin,
          "gid://shopify/Order/1",
          {
            nodes: [{ id: "gid://shopify/LineItem/1" }],
            pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
          },
          "t1",
        ),
      (error: unknown) =>
        error instanceof ShopifyOrderFetchError && error.code === "pagination",
    );
  });

  it("22 retries throttled GraphQL requests", async () => {
    let calls = 0;
    const admin = {
      graphql: async () => {
        calls += 1;
        if (calls === 1) {
          return jsonResponse(200, {
            errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
          });
        }
        return jsonResponse(200, { data: { order: { id: "ok" } } });
      },
    };
    const payload = await executeAdminGraphql(admin, "query { shop { name } }");
    assert.equal((payload.data as { order: { id: string } }).order.id, "ok");
    assert.equal(calls, 2);
  });

  it("fails closed on HTTP 429 after throttle retries", async () => {
    let calls = 0;
    const admin = {
      graphql: async () => {
        calls += 1;
        return jsonResponse(429, { errors: [{ message: "Throttled" }] });
      },
    };
    await assert.rejects(
      () => executeAdminGraphql(admin, "query { shop { name } }"),
      (error: unknown) =>
        error instanceof ShopifyOrderFetchError && error.status === 429,
    );
    assert.equal(calls, 4);
  });

  it("fails closed when the order changes during pagination", async () => {
    const admin = {
      graphql: async () =>
        jsonResponse(200, {
          data: {
            order: {
              id: "gid://shopify/Order/1",
              updatedAt: "t2",
              lineItems: {
                nodes: [{ id: "gid://shopify/LineItem/2" }],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        }),
    };
    await assert.rejects(
      () =>
        fetchRemainingOrderLineItems(
          admin,
          "gid://shopify/Order/1",
          {
            nodes: [{ id: "gid://shopify/LineItem/1" }],
            pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
          },
          "t1",
        ),
      (error: unknown) =>
        error instanceof ShopifyOrderFetchError &&
        error.code === "stale-pagination",
    );
  });

  it("37 surfaces Shopify authentication failures", async () => {
    const admin = {
      graphql: async () => jsonResponse(403, { errors: "forbidden" }),
    };
    await assert.rejects(
      () => executeAdminGraphql(admin, "query { shop { name } }"),
      (error: unknown) =>
        error instanceof ShopifyOrderFetchError && error.status === 403,
    );
  });
});

describe("webhooks", () => {
  it("23 ignores duplicate webhook deliveries", () => {
    resetOrderSyncStateForTests();
    assert.equal(rememberWebhookDelivery("wh-1"), true);
    assert.equal(rememberWebhookDelivery("wh-1"), false);
  });

  it("24 still bumps generation for out-of-order events", () => {
    resetOrderSyncStateForTests();
    bumpOrderGeneration("shop.myshopify.com", "gid://shopify/Order/1", "2026-12-17T10:00:00Z");
    const first = currentOrderGeneration("shop.myshopify.com", "gid://shopify/Order/1");
    bumpOrderGeneration("shop.myshopify.com", "gid://shopify/Order/1", "2026-12-17T09:00:00Z");
    const second = currentOrderGeneration("shop.myshopify.com", "gid://shopify/Order/1");
    assert.equal(second, first + 1);
  });

  it("25 rejects an invalid webhook HMAC", async () => {
    process.env.SHOPIFY_API_SECRET = "test-secret";
    const request = new Request("https://example.test/webhooks/orders/edited", {
      method: "POST",
      headers: { "X-Shopify-Hmac-Sha256": "invalid" },
      body: "{\"ok\":true}",
    });
    await assert.rejects(() => assertValidShopifyWebhookHmac(request));
  });

  it("25 accepts a valid raw-body HMAC", async () => {
    process.env.SHOPIFY_API_SECRET = "test-secret";
    const body = "{\"ok\":true}";
    const hmac = createHmac("sha256", "test-secret").update(body, "utf8").digest("base64");
    const request = new Request("https://example.test/webhooks/orders/edited", {
      method: "POST",
      headers: { "X-Shopify-Hmac-Sha256": hmac },
      body,
    });
    await assertValidShopifyWebhookHmac(request);
  });

  it("26 rejects a shop/tenant mismatch", () => {
    assert.equal(
      shopDomainFromWebhook("other.myshopify.com", "shop.myshopify.com"),
      null,
    );
    assert.equal(
      shopDomainFromWebhook("shop.myshopify.com", "shop.myshopify.com"),
      "shop.myshopify.com",
    );
  });

  it("27 extracts orders/edited order_id, not the edit id", () => {
    const gid = orderGidFromOrdersEditedPayload({
      order_edit: {
        id: "78912328793123782",
        order_id: "19100548104506",
      },
    });
    assert.equal(gid, "gid://shopify/Order/19100548104506");
    assert.notEqual(gid, "gid://shopify/Order/78912328793123782");
  });

  it("28 extracts orders/updated order identifiers", () => {
    assert.equal(
      orderGidFromOrdersUpdatedPayload({
        id: 19100548104506,
        admin_graphql_api_id: "gid://shopify/Order/19100548104506",
      }),
      "gid://shopify/Order/19100548104506",
    );
  });
});

describe("cache generation and display consistency", () => {
  it("29 does not treat a stale generation as current after invalidation", () => {
    resetOrderSyncStateForTests();
    const shop = "shop.myshopify.com";
    const gid = "gid://shopify/Order/1";
    const started = currentOrderGeneration(shop, gid);
    bumpOrderGeneration(shop, gid);
    assert.notEqual(currentOrderGeneration(shop, gid), started);
  });

  it("30 keeps generation state isolated per shop and order", () => {
    resetOrderSyncStateForTests();
    bumpOrderGeneration("a.myshopify.com", "gid://shopify/Order/1");
    assert.equal(currentOrderGeneration("b.myshopify.com", "gid://shopify/Order/1"), 0);
    assert.equal(currentOrderGeneration("a.myshopify.com", "gid://shopify/Order/2"), 0);
  });

  it("32 HTML and PDF share the same compare-price resolver", () => {
    const item = {
      quantity: "1,00",
      rate: "12.00",
      discount: "0.00",
      amount: "12.00",
    };
    const html = resolveDisplayedUnitPrice(item, true);
    const pdf = resolveDisplayedUnitPrice(item, true);
    assert.deepEqual(html, pdf);
    assert.equal(html.rate, "12,00");
    assert.equal(html.compareAtPrice, "");
  });
});

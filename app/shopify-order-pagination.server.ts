/**
 * Cursor-based Shopify order line-item pagination with throttle handling.
 * A partial page set is never returned as a complete order.
 */

export type AdminGraphqlClient = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
};

export class ShopifyOrderFetchError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.name = "ShopifyOrderFetchError";
    this.code = code;
    this.status = status;
  }
}

type GraphqlError = {
  message?: string;
  extensions?: { code?: string };
};

type LineItemNode = {
  id?: string | null;
  [key: string]: unknown;
};

const MAX_LINE_ITEM_PAGES = 50;
const PAGE_SIZE = 100;
const MAX_THROTTLE_RETRIES = 3;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function graphqlErrors(payload: unknown): GraphqlError[] {
  if (!payload || typeof payload !== "object") return [];
  const errors = (payload as { errors?: unknown }).errors;
  return Array.isArray(errors) ? (errors as GraphqlError[]) : [];
}

function isThrottled(status: number, errors: GraphqlError[]): boolean {
  if (status === 429) return true;
  return errors.some((error) => {
    const code = error.extensions?.code || "";
    const message = error.message || "";
    return (
      code === "THROTTLED" ||
      code === "MAX_COST_EXCEEDED" ||
      /throttl/i.test(message)
    );
  });
}

export async function executeAdminGraphql(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let attempt = 0;
  while (attempt <= MAX_THROTTLE_RETRIES) {
    let response: Response;
    try {
      response = await admin.graphql(query, { variables });
    } catch {
      throw new ShopifyOrderFetchError(
        "network",
        "Shopify Admin API request failed before a response was received.",
        502,
      );
    }
    const status = response.status;
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    const errors = graphqlErrors(payload);

    if (status === 401 || status === 403) {
      throw new ShopifyOrderFetchError(
        "auth",
        `Shopify Admin API authentication failed (${status}).`,
        status,
      );
    }

    if (isThrottled(status, errors) && attempt < MAX_THROTTLE_RETRIES) {
      attempt += 1;
      await sleep(250 * attempt);
      continue;
    }

    if (status === 429) {
      throw new ShopifyOrderFetchError(
        "throttled",
        "Shopify Admin API throttled the order request.",
        429,
      );
    }

    if (status >= 500) {
      throw new ShopifyOrderFetchError(
        "upstream",
        `Shopify Admin API returned ${status}.`,
        502,
      );
    }

    if (!response.ok && status !== 200) {
      throw new ShopifyOrderFetchError(
        "http",
        `Shopify Admin API request failed (${status}).`,
        status >= 400 ? status : 502,
      );
    }

    const data = (payload as { data?: unknown } | null)?.data;
    if (errors.length > 0 && !data) {
      throw new ShopifyOrderFetchError(
        "graphql",
        "Shopify GraphQL returned errors for the order request.",
        502,
      );
    }
    if (errors.length > 0 && data) {
      throw new ShopifyOrderFetchError(
        "partial-data",
        "Shopify GraphQL returned partial order data.",
        502,
      );
    }

    if (!payload || typeof payload !== "object") {
      throw new ShopifyOrderFetchError(
        "invalid-response",
        "Shopify GraphQL returned an invalid response.",
        502,
      );
    }

    return payload as Record<string, unknown>;
  }

  throw new ShopifyOrderFetchError(
    "throttled",
    "Shopify Admin API throttled the order request.",
    429,
  );
}

export const ORDER_LINE_ITEMS_PAGE_QUERY = `#graphql
  query SalesOrderLineItemsPage($id: ID!, $after: String) {
    order(id: $id) {
      id
      updatedAt
      lineItems(first: ${PAGE_SIZE}, after: $after) {
        nodes {
          id
          title
          variantTitle
          name
          quantity
          currentQuantity
          sku
          originalUnitPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          originalTotalSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          totalDiscountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          discountedTotalSet(withCodeDiscounts: true) { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          discountedUnitPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          priceAfterAllDiscountsBeforeTaxesSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          discountAllocations {
            allocatedAmountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          }
          taxLines {
            rate
            ratePercentage
            priceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          }
          image { url }
          variant {
            sku
            barcode
            title
            compareAtPrice
            price
            selectedOptions { name value }
            product { featuredImage { url } }
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

export async function fetchRemainingOrderLineItems(
  admin: AdminGraphqlClient,
  orderGid: string,
  firstPage: {
    nodes: LineItemNode[];
    pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null;
  },
  expectedUpdatedAt: string | null,
): Promise<LineItemNode[]> {
  const collected: LineItemNode[] = [];
  const seen = new Set<string>();

  const pushNodes = (nodes: LineItemNode[]) => {
    for (const node of nodes) {
      const id = typeof node?.id === "string" ? node.id : "";
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      collected.push(node);
    }
  };

  pushNodes(firstPage.nodes ?? []);

  let hasNextPage = Boolean(firstPage.pageInfo?.hasNextPage);
  let cursor = firstPage.pageInfo?.endCursor ?? null;
  let pages = 1;
  const seenCursors = new Set<string>();

  while (hasNextPage) {
    if (!cursor) {
      throw new ShopifyOrderFetchError(
        "pagination",
        "Shopify line item pagination was missing an end cursor.",
      );
    }
    if (seenCursors.has(cursor)) {
      throw new ShopifyOrderFetchError(
        "pagination",
        "Shopify line item pagination repeated a cursor.",
      );
    }
    seenCursors.add(cursor);
    pages += 1;
    if (pages > MAX_LINE_ITEM_PAGES) {
      throw new ShopifyOrderFetchError(
        "pagination",
        "Shopify line item pagination exceeded the safe page limit.",
      );
    }

    const payload = await executeAdminGraphql(
      admin,
      ORDER_LINE_ITEMS_PAGE_QUERY,
      { id: orderGid, after: cursor },
    );
    const order = (payload.data as { order?: Record<string, unknown> } | undefined)
      ?.order;
    if (!order) {
      throw new ShopifyOrderFetchError(
        "pagination",
        "Shopify line item pagination returned no order.",
      );
    }
    const updatedAt =
      typeof order.updatedAt === "string" ? order.updatedAt : null;
    if (expectedUpdatedAt && updatedAt && updatedAt !== expectedUpdatedAt) {
      throw new ShopifyOrderFetchError(
        "stale-pagination",
        "The Shopify order changed while line items were being fetched.",
        409,
      );
    }
    const connection = order.lineItems as
      | {
          nodes?: LineItemNode[];
          pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null };
        }
      | undefined;
    if (!connection || !Array.isArray(connection.nodes)) {
      throw new ShopifyOrderFetchError(
        "pagination",
        "Shopify line item pagination returned an incomplete page.",
      );
    }
    pushNodes(connection.nodes);
    hasNextPage = Boolean(connection.pageInfo?.hasNextPage);
    cursor = connection.pageInfo?.endCursor ?? null;
  }

  return collected;
}

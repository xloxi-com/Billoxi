import { createHmac, timingSafeEqual } from "node:crypto";

const PRINT_TOKEN_TTL_MS = 10 * 60 * 1000;

export type ExtensionPrintAccess = {
  shop: string;
  orderId: string;
  documents: string;
  autoprint: boolean;
  invoiceId?: string | null;
  exp: number;
};

function apiSecret(): string {
  return process.env.SHOPIFY_API_SECRET?.trim() || "";
}

function encodePayload(payload: ExtensionPrintAccess): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function sign(encoded: string): string {
  return createHmac("sha256", apiSecret())
    .update(`billoxi-print:${encoded}`)
    .digest("base64url");
}

export function createExtensionPrintAccessToken(args: {
  shop: string;
  orderId: string;
  documents: string[];
  autoprint?: boolean;
  invoiceId?: string | null;
  now?: number;
}): string {
  if (!apiSecret()) {
    throw new Error("SHOPIFY_API_SECRET is not configured");
  }
  const payload: ExtensionPrintAccess = {
    shop: args.shop,
    orderId: args.orderId,
    documents: args.documents.join(","),
    autoprint: args.autoprint === true,
    invoiceId: args.invoiceId || null,
    exp: (args.now ?? Date.now()) + PRINT_TOKEN_TTL_MS,
  };
  const encoded = encodePayload(payload);
  return `${encoded}.${sign(encoded)}`;
}

export function verifyExtensionPrintAccessToken(
  token: string,
  now = Date.now(),
): ExtensionPrintAccess | null {
  if (!apiSecret()) return null;
  const raw = String(token || "").trim();
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const encoded = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  const expected = sign(encoded);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as ExtensionPrintAccess;
    if (
      !payload?.shop ||
      !/^\d+$/.test(String(payload.orderId || "")) ||
      !payload.documents ||
      !Number.isFinite(payload.exp)
    ) {
      return null;
    }
    if (payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export function currentSalesOrderPrintBlockReason(order: {
  reconciliationFailed?: boolean;
} | null): string | null {
  if (!order) return "Order not found.";
  if (order.reconciliationFailed) {
    return "Sales Order totals do not reconcile with Shopify. Wait for automatic sync to finish, then retry.";
  }
  return null;
}

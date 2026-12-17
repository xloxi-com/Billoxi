import type { LoaderFunctionArgs } from "react-router";

import { createDomDownloadTicket } from "../extension-dom-download-ticket.server";
import {
  createExtensionPrintAccessToken,
  verifyExtensionPrintAccessToken,
} from "../extension-print-access.server";
import { buildExtensionPrintPages } from "../extension-print-pages.server";
import {
  buildExtensionPrintHtml,
  type PrintDocumentPayload,
} from "../extension-print-html.server";
import {
  createExtensionPrintTicket,
  peekExtensionPrintTicket,
} from "../extension-print-ticket.server";
import { extensionPublicOrigin } from "../extension-public-origin.server";
import { incrementShopMonthlyUsage } from "../shop-monthly-usage.server";
import type {
  SalesOrderDocumentData,
  TemplateEditorSettings,
} from "../sales-order-document";
import type { StoreDetails } from "../store-details";
import { authenticate, unauthenticated } from "../shopify.server";
import { getShopPlanIdForShop } from "../plan-access.server";
import {
  assertOrderQuotaAllows,
  OrderQuotaExceededError,
} from "../order-quota.server";
import { getShopPlanIdForGating } from "../plan-access";
import { PLACEHOLDER_CURRENT_PLAN_ID } from "../plan-features";

/**
 * Admin print-action document:
 * 1) Authenticated prep (?prep=1) builds static HTML and returns { ticket, src }
 * 2) Ticket GET (?ticket=) serves HTML for the print iframe (no auth / no scripts)
 */
function applyPrintFrameHeaders(headers: Headers, request: Request) {
  const origin = request.headers.get("Origin");
  headers.set("Access-Control-Allow-Origin", origin || "*");
  headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, X-Requested-With",
  );
  headers.set("Access-Control-Max-Age", "86400");
  headers.set("Vary", "Origin");
  headers.delete("X-Frame-Options");
  headers.set(
    "Content-Security-Policy",
    "frame-ancestors https://admin.shopify.com https://*.myshopify.com https://extensions.shopifycdn.com;",
  );
}

function optionsResponse(request: Request) {
  const headers = new Headers();
  applyPrintFrameHeaders(headers, request);
  return new Response(null, { status: 204, headers });
}

function corsJson(request: Request, body: unknown, status = 200) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  applyPrintFrameHeaders(headers, request);
  return new Response(JSON.stringify(body), { status, headers });
}

function throwHtml(request: Request, html: string, status = 200): never {
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  applyPrintFrameHeaders(headers, request);
  throw new Response(html, { status, headers });
}

type DocumentKind =
  | "sales-order"
  | "invoice"
  | "draft"
  | "credit-note"
  | "packing-slip"
  | "return";

function parseDocumentKinds(value: string): DocumentKind[] {
  const allowed = new Set<DocumentKind>([
    "sales-order",
    "invoice",
    "draft",
    "credit-note",
    "packing-slip",
    "return",
  ]);
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const kinds: DocumentKind[] = [];
  for (const part of parts) {
    if (allowed.has(part as DocumentKind)) {
      kinds.push(part as DocumentKind);
    }
  }
  if (kinds.length === 0) return ["sales-order"];
  return [...new Set(kinds)];
}

function errorHtml(message: string) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Print unavailable</title>
  <link rel="icon" href="/billoxi-favicon.svg" type="image/svg+xml" />
  <link rel="shortcut icon" href="/billoxi-favicon.svg" />
  <style>
    body { font-family: system-ui, sans-serif; padding: 24px; color: #202223; margin: 0; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { margin: 0; color: #6d7175; }
  </style>
</head>
<body>
  <h1>Print unavailable</h1>
  <p>${message.replace(/</g, "&lt;")}</p>
</body>
</html>`;
}

export async function loader({ request }: LoaderFunctionArgs) {
  if (request.method === "OPTIONS") {
    return optionsResponse(request);
  }

  const url = new URL(request.url);
  const printToken = String(url.searchParams.get("printToken") || "").trim();
  const ticketId = String(url.searchParams.get("ticket") || "").trim();

  if (printToken) {
    const access = verifyExtensionPrintAccessToken(printToken);
    if (!access) {
      throwHtml(
        request,
        errorHtml(
          "Print preview expired. Close and open Billoxi print again.",
        ),
        410,
      );
    }

    try {
      const { admin } = await unauthenticated.admin(access.shop);
      const planId =
        (await getShopPlanIdForShop(access.shop)) || PLACEHOLDER_CURRENT_PLAN_ID;
      await assertOrderQuotaAllows(access.shop, planId, [
        `gid://shopify/Order/${access.orderId}`,
      ]);
      const pages = await buildExtensionPrintPages({
        admin,
        shop: access.shop,
        orderId: access.orderId,
        invoiceId: access.invoiceId,
        documentKinds: parseDocumentKinds(access.documents),
      });
      const html = await buildExtensionPrintHtml(pages, {
        autoprint: access.autoprint,
      });
      throwHtml(request, html, 200);
    } catch (error) {
      if (error instanceof Response) throw error;
      if (error instanceof OrderQuotaExceededError) {
        throwHtml(request, errorHtml(error.message), 403);
      }
      const message =
        error instanceof Error
          ? error.message
          : "Failed to refresh the print document";
      console.error("[extension-document-print] live print failed:", error);
      throwHtml(request, errorHtml(message), 409);
    }
  }

  if (ticketId) {
    const cached = peekExtensionPrintTicket(ticketId);
    if (!cached) {
      console.warn("[extension-document-print] ticket miss", ticketId);
      throwHtml(
        request,
        errorHtml(
          "Print preview expired. Close and open Billoxi print again.",
        ),
        410,
      );
    }
    console.info(
      "[extension-document-print] ticket hit",
      ticketId,
      cached.contentType,
      cached.body.byteLength,
    );
    const headers = new Headers({
      "Content-Type": cached.contentType,
      "Cache-Control": "no-store",
    });
    applyPrintFrameHeaders(headers, request);
    throw new Response(Buffer.from(cached.body), { status: 200, headers });
  }

  const isPrep = url.searchParams.get("prep") === "1";

  let session: Awaited<ReturnType<typeof authenticate.admin>>["session"];
  let billing: Awaited<ReturnType<typeof authenticate.admin>>["billing"];
  let admin: Awaited<ReturnType<typeof authenticate.admin>>["admin"];

  try {
    ({ session, billing, admin } = await authenticate.admin(request));
  } catch (error) {
    if (error instanceof Response) {
      const status =
        error.status === 302 || error.status === 303 ? 401 : error.status || 401;
      if (isPrep) {
        return corsJson(
          request,
          { ok: false, error: "Authentication required" },
          status,
        );
      }
      throwHtml(
        request,
        errorHtml(
          "Authentication required. Close and open Print → Billoxi again.",
        ),
        status,
      );
    }
    throw error;
  }

  const orderId = String(url.searchParams.get("orderId") || "")
    .replace(/^gid:\/\/shopify\/(?:DraftOrder|Order)\//i, "")
    .trim();
  const invoiceId = String(url.searchParams.get("invoiceId") || "").trim() || null;
  const documentKinds = parseDocumentKinds(
    String(url.searchParams.get("document") || "sales-order"),
  );
  const autoprint = url.searchParams.get("autoprint") === "1";

  if (!orderId || !/^\d+$/.test(orderId)) {
    if (isPrep) {
      return corsJson(request, { ok: false, error: "Order not found" }, 404);
    }
    throwHtml(request, errorHtml("Order not found."), 404);
  }

  const orderGidForQuota =
    documentKinds[0] === "draft"
      ? `gid://shopify/DraftOrder/${orderId}`
      : `gid://shopify/Order/${orderId}`;
  try {
    const planId =
      (await getShopPlanIdForGating(billing)) || PLACEHOLDER_CURRENT_PLAN_ID;
    await assertOrderQuotaAllows(session.shop, planId, [orderGidForQuota]);
  } catch (error) {
    if (error instanceof OrderQuotaExceededError) {
      if (isPrep) {
        return corsJson(request, { ok: false, error: error.message }, 403);
      }
      throwHtml(request, errorHtml(error.message), 403);
    }
    throw error;
  }

  try {
    const includesCurrentSalesOrder = documentKinds.includes("sales-order");
    const pages: PrintDocumentPayload[] = includesCurrentSalesOrder
      ? await buildExtensionPrintPages({
          admin,
          shop: session.shop,
          orderId,
          invoiceId,
          documentKinds,
        })
      : [];

    if (!includesCurrentSalesOrder) {
      for (const documentKind of documentKinds) {
        const ticketResult = await createDomDownloadTicket({
          request,
          orderId,
          documentKind,
          shop: session.shop,
        });
        if (!("payload" in ticketResult)) {
          throw new Error(ticketResult.error || `${documentKind} not found`);
        }

        pages.push({
          order: ticketResult.payload.order as unknown as SalesOrderDocumentData,
          settings:
            ticketResult.payload.settings as unknown as TemplateEditorSettings,
          storeDetails:
            ticketResult.payload.storeDetails as unknown as StoreDetails,
          templateId: String(ticketResult.payload.templateId || ""),
          documentKind,
        });
      }
    }

    if (pages.length === 0) {
      if (isPrep) {
        return corsJson(request, { ok: false, error: "Document not found" }, 404);
      }
      throwHtml(request, errorHtml("Document not found."), 404);
    }

    const html = await buildExtensionPrintHtml(pages, { autoprint });
    let relativeSrc: string;
    if (includesCurrentSalesOrder) {
      const printToken = createExtensionPrintAccessToken({
        shop: session.shop,
        orderId,
        documents: documentKinds,
        autoprint,
        invoiceId,
      });
      relativeSrc = `/extension-document-print?printToken=${encodeURIComponent(printToken)}&t=${Date.now()}`;
    } else {
      const body = Buffer.from(html);
      const ticket = createExtensionPrintTicket({
        body,
        contentType: "text/html; charset=utf-8",
        fileName: "billoxi-print.html",
        shop: session.shop,
      });
      relativeSrc = `/extension-document-print?ticket=${encodeURIComponent(ticket)}`;
    }
    const src = autoprint
      ? `${extensionPublicOrigin(request)}${relativeSrc}`
      : relativeSrc;

    const firstOrder = pages[0]?.order;
    const orderName =
      typeof firstOrder?.name === "string" && firstOrder.name.trim()
        ? firstOrder.name.trim()
        : null;
    const documentNumber =
      typeof firstOrder?.documentNumber === "string" &&
      firstOrder.documentNumber.trim()
        ? firstOrder.documentNumber.trim()
        : null;

    const primaryKind = documentKinds[0] || "sales-order";
    void incrementShopMonthlyUsage(session.shop, "printed", 1, {
      documentKind: primaryKind,
      documentNumber,
      orderGid: orderId
        ? primaryKind === "draft"
          ? `gid://shopify/DraftOrder/${orderId}`
          : `gid://shopify/Order/${orderId}`
        : null,
      orderName,
      processType: "extension",
    });

    console.info(
      "[extension-document-print] prepared html",
      session.shop,
      orderId,
      documentKinds.join(","),
      includesCurrentSalesOrder ? "live" : "ticket",
      html.length,
    );

    if (isPrep) {
      return corsJson(request, { ok: true, src });
    }

    throwHtml(request, html, 200);
  } catch (error) {
    if (error instanceof Response) throw error;
    const message =
      error instanceof Error ? error.message : "Failed to build print preview";
    console.error("[extension-document-print] failed:", error);
    if (isPrep) {
      return corsJson(request, { ok: false, error: message }, 500);
    }
    throwHtml(request, errorHtml(message), 500);
  }
}

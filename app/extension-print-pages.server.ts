import {
  DEFAULT_INVOICE_TEMPLATE_ID,
  DEFAULT_PACKING_SLIP_TEMPLATE_ID,
  findTemplatePreset,
  resolveDocumentNotes,
  resolveSalesOrderTemplateId,
  toOrderGid,
  type TemplateEditorSettings,
} from "./sales-order-document";
import {
  fetchSalesOrderDocument,
  loadDocumentTemplateSettings,
  loadSalesOrderTemplateSettings,
} from "./sales-order-document.server";
import { loadIssuedInvoiceDocument } from "./invoice-issuance.server";
import {
  InvoiceLinkAmbiguousError,
  loadInvoiceById,
  resolveInvoiceLinkTarget,
} from "./invoice-lifecycle.server";
import {
  getSalesOrderDocumentDetails,
  getSalesOrderDocumentNumbersByOrderGids,
} from "./sales-order-number.server";
import { ensureInvoiceDocumentNumbers } from "./order-invoice-status.server";
import {
  ensurePackingSlipDocumentNumbers,
  getPackingSlipMetaByOrderGids,
} from "./order-packing-slip-status.server";
import { loadSelectedTemplateForShop } from "./shop-settings.server";
import type { PrintDocumentPayload } from "./extension-print-html.server";
import { currentSalesOrderPrintBlockReason } from "./extension-print-access.server";
import type { StoreDetails } from "./store-details";

type AdminClient = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
};

function resolveInvoiceTemplateId(value: string | null | undefined) {
  if (value && findTemplatePreset(value)?.id.startsWith("invoice-")) {
    return value;
  }
  return DEFAULT_INVOICE_TEMPLATE_ID;
}

function resolvePackingSlipTemplateId(value: string | null | undefined) {
  if (value && findTemplatePreset(value)?.id.startsWith("packing-")) {
    return value;
  }
  return DEFAULT_PACKING_SLIP_TEMPLATE_ID;
}

async function loadCurrentSalesOrderPrintPage(args: {
  admin: AdminClient;
  shop: string;
  orderId: string;
}): Promise<PrintDocumentPayload> {
  const orderGid = toOrderGid(args.orderId);
  const shopSelectedTemplateId = await loadSelectedTemplateForShop(
    args.shop,
    "sales-order",
  );
  const templateId = resolveSalesOrderTemplateId(shopSelectedTemplateId);
  const [order, template, documentNumbers, soDetails] = await Promise.all([
    fetchSalesOrderDocument(args.admin, orderGid, {
      shop: args.shop,
      bypassCache: true,
      dataPolicy: "current-sales-order",
    }),
    loadSalesOrderTemplateSettings(args.shop, templateId, args.admin),
    getSalesOrderDocumentNumbersByOrderGids(args.shop, templateId, [orderGid]),
    getSalesOrderDocumentDetails(args.shop, templateId, orderGid),
  ]);

  const blocked = currentSalesOrderPrintBlockReason(order);
  if (blocked || !order) {
    throw new Error(blocked || "Order not found.");
  }

  const documentNumber = documentNumbers.get(order.id) ?? order.name;
  return {
    order: {
      ...order,
      documentNumber,
    },
    settings: {
      ...template.settings,
      notes: resolveDocumentNotes({
        savedNote: soDetails?.customerNote,
        orderNote: order.orderNote,
        defaultNotes: template.settings.notes ?? "",
        preferShopifyOrderNote: template.settings.preferShopifyOrderNote,
      }),
      terms: soDetails?.terms ?? template.settings.terms,
    },
    storeDetails: template.storeDetails,
    templateId: template.templateId,
    documentKind: "sales-order",
  };
}

async function loadInvoicePrintPage(args: {
  admin: AdminClient;
  shop: string;
  orderId: string;
  invoiceId?: string | null;
}): Promise<PrintDocumentPayload> {
  const orderGid = toOrderGid(args.orderId);
  const [shopSelectedInvoiceTemplateId, shopSelectedSalesOrderTemplateId] =
    await Promise.all([
      loadSelectedTemplateForShop(args.shop, "invoice"),
      loadSelectedTemplateForShop(args.shop, "sales-order"),
    ]);
  const templateId = resolveInvoiceTemplateId(shopSelectedInvoiceTemplateId);
  const salesOrderTemplateId = resolveSalesOrderTemplateId(
    shopSelectedSalesOrderTemplateId,
  );
  let order;
  let template;
  try {
    [order, template] = await Promise.all([
      loadIssuedInvoiceDocument(args.admin, orderGid, {
        shop: args.shop,
        invoiceId: args.invoiceId,
      }),
      loadDocumentTemplateSettings(args.shop, "invoice", templateId, args.admin),
    ]);
  } catch (error) {
    if (error instanceof InvoiceLinkAmbiguousError) {
      throw new Error(error.message);
    }
    throw error;
  }
  if (!order) throw new Error("Order not found.");
  const resolution = await resolveInvoiceLinkTarget(
    args.shop,
    orderGid,
    args.invoiceId,
  );
  if (resolution.status === "ambiguous") {
    throw new Error("This order has more than one invoice. Choose the invoice to open.");
  }
  const currentMeta =
    resolution.status === "found"
      ? await loadInvoiceById(args.shop, resolution.invoice.id)
      : null;
  if (!currentMeta) throw new Error("Invoice not found for this order");

  const [ensured, soNumbers] = await Promise.all([
    currentMeta.documentNumber
      ? Promise.resolve(new Map<string, string>())
      : ensureInvoiceDocumentNumbers(args.shop, [order.id]),
    getSalesOrderDocumentNumbersByOrderGids(args.shop, salesOrderTemplateId, [
      order.id,
    ]),
  ]);

  const documentNumber =
    currentMeta.documentNumber || ensured.get(order.id) || order.name;
  const settings: TemplateEditorSettings = {
    ...template.settings,
    notes: resolveDocumentNotes({
      savedNote: currentMeta.customerNote,
      orderNote: order.orderNote,
      defaultNotes: template.settings.notes ?? "",
      preferShopifyOrderNote: template.settings.preferShopifyOrderNote,
    }),
    terms: currentMeta.terms ?? template.settings.terms,
  };

  return {
    order: {
      ...order,
      documentNumber,
      referenceNumber: soNumbers.get(order.id) || undefined,
      documentDate: currentMeta.invoicedAt?.toISOString() || order.createdAt,
    },
    settings,
    storeDetails: template.storeDetails as StoreDetails,
    templateId: template.templateId,
    documentKind: "invoice",
  };
}

async function loadPackingSlipPrintPage(args: {
  admin: AdminClient;
  shop: string;
  orderId: string;
}): Promise<PrintDocumentPayload> {
  const orderGid = toOrderGid(args.orderId);
  const [shopSelectedPacking, shopSelectedSo] = await Promise.all([
    loadSelectedTemplateForShop(args.shop, "packing-slip"),
    loadSelectedTemplateForShop(args.shop, "sales-order"),
  ]);
  const templateId = resolvePackingSlipTemplateId(shopSelectedPacking);
  const salesOrderTemplateId = resolveSalesOrderTemplateId(shopSelectedSo);
  const [order, template, packingMeta, soNumbers] = await Promise.all([
    fetchSalesOrderDocument(args.admin, orderGid, { shop: args.shop }),
    loadDocumentTemplateSettings(
      args.shop,
      "packing-slip",
      templateId,
      args.admin,
    ),
    getPackingSlipMetaByOrderGids(args.shop, [orderGid]),
    getSalesOrderDocumentNumbersByOrderGids(args.shop, salesOrderTemplateId, [
      orderGid,
    ]),
  ]);
  if (!order) throw new Error("Order not found.");
  const currentMeta = packingMeta.get(order.id);
  if (!currentMeta) throw new Error("Packing slip not found for this order");

  const ensured = !currentMeta.documentNumber
    ? await ensurePackingSlipDocumentNumbers(args.shop, [order.id])
    : new Map<string, string>();
  const documentNumber =
    currentMeta.documentNumber ||
    ensured.get(order.id) ||
    soNumbers.get(order.id) ||
    order.name;

  return {
    order: {
      ...order,
      documentNumber,
      referenceNumber: soNumbers.get(order.id) || undefined,
      documentDate: currentMeta.convertedAt?.toISOString() || order.createdAt,
    },
    settings: template.settings,
    storeDetails: template.storeDetails,
    templateId: template.templateId,
    documentKind: "packing-slip",
  };
}

export async function buildExtensionPrintPages(args: {
  admin: AdminClient;
  shop: string;
  orderId: string;
  invoiceId?: string | null;
  documentKinds: Array<"sales-order" | "invoice" | "packing-slip" | string>;
}): Promise<PrintDocumentPayload[]> {
  const pages: PrintDocumentPayload[] = [];
  for (const documentKind of args.documentKinds) {
    if (documentKind === "sales-order") {
      pages.push(
        await loadCurrentSalesOrderPrintPage({
          admin: args.admin,
          shop: args.shop,
          orderId: args.orderId,
        }),
      );
      continue;
    }
    if (documentKind === "invoice") {
      pages.push(
        await loadInvoicePrintPage({
          admin: args.admin,
          shop: args.shop,
          orderId: args.orderId,
          invoiceId: args.invoiceId,
        }),
      );
      continue;
    }
    if (documentKind === "packing-slip") {
      pages.push(
        await loadPackingSlipPrintPage({
          admin: args.admin,
          shop: args.shop,
          orderId: args.orderId,
        }),
      );
      continue;
    }
    throw new Error(`${documentKind} print is not available from this action`);
  }
  return pages;
}

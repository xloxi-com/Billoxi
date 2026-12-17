import type { StoreDetails } from "./store-details";
import { formatStoreAddressLines } from "./store-details";
import { normalizeTemplateLanguage } from "./template-languages";

export type PaymentStatusStyle =
  | "boxed"
  | "underTotal"
  | "inTotals"
  | "splitPanels"
  | "balanceBanner";

export type SalesOrderLogoPosition = "left" | "right" | "center";

export type SalesOrderMetaStyle =
  | "boxed"
  | "outline"
  | "plain"
  | "strip"
  | "card"
  | "inverted";

/** Bill To / Ship To / Customer Details column order on the document. */
export type AddressBlockKey = "billing" | "shipping" | "customer";

export const DEFAULT_ADDRESS_BLOCK_ORDER: AddressBlockKey[] = [
  "billing",
  "shipping",
  "customer",
];

export function normalizeAddressBlockOrder(
  value: unknown,
  fallback: AddressBlockKey[] = DEFAULT_ADDRESS_BLOCK_ORDER,
): AddressBlockKey[] {
  const allowed = new Set<AddressBlockKey>(DEFAULT_ADDRESS_BLOCK_ORDER);
  const seen = new Set<AddressBlockKey>();
  const next: AddressBlockKey[] = [];
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (
        (entry === "billing" ||
          entry === "shipping" ||
          entry === "customer") &&
        allowed.has(entry) &&
        !seen.has(entry)
      ) {
        seen.add(entry);
        next.push(entry);
      }
    }
  }
  for (const key of fallback) {
    if (!seen.has(key)) next.push(key);
  }
  return next;
}

export const PAYMENT_STATUS_STYLES: ReadonlyArray<{
  value: PaymentStatusStyle;
  label: string;
}> = [
  { value: "boxed", label: "Style 1 – Boxed" },
  { value: "underTotal", label: "Style 2 – Under Total" },
  { value: "inTotals", label: "Style 3 – In totals list (under Total)" },
  { value: "splitPanels", label: "Style 4 – Split panels" },
  { value: "balanceBanner", label: "Style 5 – Balance banner" },
];

export function normalizePaymentStatusStyle(
  value: unknown,
  fallback: PaymentStatusStyle = "inTotals",
): PaymentStatusStyle {
  if (
    value === "boxed" ||
    value === "underTotal" ||
    value === "inTotals" ||
    value === "splitPanels" ||
    value === "balanceBanner"
  ) {
    return value;
  }
  return fallback;
}

export type TemplateAppearance = {
  textColor: string;
  headingColor: string;
  mutedColor: string;
  organizationColor: string;
  companyColor: string;
  customerNameColor: string;
  customerDetailsColor: string;
  orderNumberColor: string;
  tableHeaderBackground: string;
  tableHeaderText: string;
  tableBorderColor: string;
  totalHighlightBackground: string;
  /** Unit / rate price text color */
  unitPriceColor: string;
  /** Strikethrough compare price color */
  comparePriceColor: string;
  bodyFontSize: number;
  titleFontSize: number;
  organizationFontSize: number;
  /** Store address / phone / email under organization name */
  organizationDetailsFontSize: number;
  companyFontSize: number;
  customerNameFontSize: number;
  customerDetailsFontSize: number;
  /** Bill To / Ship To / Customer Details section labels only */
  addressLabelFontSize: number;
  orderNumberFontSize: number;
  metadataFontSize: number;
  tableHeaderFontSize: number;
  tableBodyFontSize: number;
  totalsFontSize: number;
  paymentStatusLabelFontSize: number;
  paymentStatusValueFontSize: number;
  taxSummaryTitleFontSize: number;
  taxSummaryHeaderFontSize: number;
  taxSummaryBodyFontSize: number;
  notesLabelFontSize: number;
  notesBodyFontSize: number;
  termsLabelFontSize: number;
  termsBodyFontSize: number;
  notesLabelColor: string;
  notesBodyColor: string;
  termsLabelColor: string;
  termsBodyColor: string;
  paymentStatusLabelColor: string;
  paymentStatusValueColor: string;
  paymentStatusBorderColor: string;
  taxSummaryTitleColor: string;
  taxSummaryHeaderBackground: string;
  taxSummaryHeaderText: string;
  taxSummaryTextColor: string;
  taxSummaryBorderColor: string;
};

export type TemplateDateFormat =
  | "YYYY/MM/DD"
  | "YYYY-MM-DD"
  | "YYYY.MM.DD"
  | "DD/MM/YYYY"
  | "DD-MM-YYYY"
  | "DD.MM.YYYY"
  | "YYYY MMMM DD"
  | "MMMM DD, YYYY"
  | "DD MMMM, YYYY"
  | "DD MMMM YYYY";

export const TEMPLATE_DATE_FORMATS: ReadonlyArray<{
  value: TemplateDateFormat;
  /** Example label for Aug 8, 2026 — mirrors the Select options. */
  label: string;
}> = [
  { value: "YYYY/MM/DD", label: "2026/08/08" },
  { value: "YYYY-MM-DD", label: "2026-08-08" },
  { value: "YYYY.MM.DD", label: "2026.08.08" },
  { value: "DD/MM/YYYY", label: "08/08/2026" },
  { value: "DD-MM-YYYY", label: "08-08-2026" },
  { value: "DD.MM.YYYY", label: "08.08.2026" },
  { value: "YYYY MMMM DD", label: "2026 August 08" },
  { value: "MMMM DD, YYYY", label: "August 08, 2026" },
  { value: "DD MMMM, YYYY", label: "08 August, 2026" },
  { value: "DD MMMM YYYY", label: "08 August 2026" },
];

export const DEFAULT_TEMPLATE_DATE_FORMAT: TemplateDateFormat = "DD-MM-YYYY";

export function normalizeTemplateDateFormat(
  value: unknown,
  fallback: TemplateDateFormat = DEFAULT_TEMPLATE_DATE_FORMAT,
): TemplateDateFormat {
  if (typeof value === "string") {
    const match = TEMPLATE_DATE_FORMATS.find((entry) => entry.value === value);
    if (match) return match.value;
  }
  return fallback;
}

export type TemplateCurrencyDisplay = "symbol" | "code";

export const TEMPLATE_CURRENCY_DISPLAYS: ReadonlyArray<{
  value: TemplateCurrencyDisplay;
  label: string;
}> = [
  { value: "symbol", label: "Symbol (e.g. $, ₹, €, ฿)" },
  { value: "code", label: "Letters (e.g. USD, INR, EUR, THB)" },
];

export const DEFAULT_TEMPLATE_CURRENCY_DISPLAY: TemplateCurrencyDisplay =
  "symbol";

export function normalizeTemplateCurrencyDisplay(
  value: unknown,
  fallback: TemplateCurrencyDisplay = DEFAULT_TEMPLATE_CURRENCY_DISPLAY,
): TemplateCurrencyDisplay {
  if (value === "symbol" || value === "code") return value;
  return fallback;
}

export type TemplateEditorSettings = {
  name: string;
  /** Document label language (Bill To, totals, columns, etc.). */
  language?: string;
  /** How order / document dates render on the template. */
  dateFormat?: TemplateDateFormat;
  /** Currency as symbol ($) or ISO letters (USD). */
  currencyDisplay?: TemplateCurrencyDisplay;
  paperSize: "A5" | "A4" | "Letter";
  orientation: "portrait" | "landscape";
  margins: { top: number; bottom: number; left: number; right: number };
  /**
   * Bumps when premium template look (colors/fonts/finance blocks) is applied.
   * Used to upgrade older saved customizations once without wiping later edits.
   */
  designVersion?: number;
  /**
   * Once true, merchant `showShopifyOrder` is respected.
   * Missing/false → Shopify Order# stays off (product default), even if an older
   * save still has header.showShopifyOrder: true from the previous default.
   */
  shopifyOrderDefaultReset?: boolean;
  /** @deprecated Prefer taxSummary.enabled */
  showTaxSummaryTable?: boolean;
  taxSummary: {
    enabled: boolean;
    title: string;
    detailsLabel: string;
    showTaxableAmount: boolean;
    taxableAmountLabel: string;
    showTaxAmount: boolean;
    taxAmountLabel: string;
    showTotalAmount: boolean;
    totalAmountLabel: string;
    totalLabel: string;
  };
  fontFamily: string;
  backgroundColor: string;
  appearance: TemplateAppearance;
  logoDataUrl?: string;
  logoFileName?: string;
  logoSize: number;
  /** Header logo placement — gated by template admin capabilities. */
  logoPosition: SalesOrderLogoPosition;
  /** Order Date / Ref# / Payment Method block style. */
  metaStyle: SalesOrderMetaStyle;
  header: {
    showLogo: boolean;
    showOrganization: boolean;
    /** @deprecated Prefer showBilling / showShipping / showCustomerDetails */
    showCustomer: boolean;
    showBilling: boolean;
    showShipping: boolean;
    showCustomerDetails: boolean;
    showDocumentTitle: boolean;
    showOrderNumber: boolean;
    showDate: boolean;
    /** Billoxi sales-order number (SO-…) in the meta box. */
    showReference: boolean;
    /** Shopify order name (#1234) in the meta box. */
    showShopifyOrder: boolean;
    showExpectedShipmentDate: boolean;
    showPaymentMethod: boolean;
    showDeliveryMethod: boolean;
  };
  billingDetails: Array<{ key: string; enabled: boolean; label: string }>;
  shippingDetails: Array<{ key: string; enabled: boolean; label: string }>;
  /** Third column: Customer Details (separate from Bill To / Ship To). */
  customerBlockDetails: Array<{ key: string; enabled: boolean; label: string }>;
  /** Left-to-right order of Bill To / Ship To / Customer Details. */
  addressBlockOrder: AddressBlockKey[];
  transactionLabels: {
    organization: string;
    customer: string;
    shipping: string;
    customerDetails: string;
    documentTitle: string;
    orderNumber: string;
    date: string;
    reference: string;
    shopifyOrder: string;
    expectedShipmentDate: string;
    paymentMethod: string;
    deliveryMethod: string;
    deliveryMethodPickup: string;
    deliveryMethodShipping: string;
  };
  numbering: {
    prefix: string;
    startingNumber: string;
    suffix: string;
  };
  columns: Array<{
    key: string;
    enabled: boolean;
    width: number;
    label: string;
    showUnit?: boolean;
    showComparePrice?: boolean;
    showImage?: boolean;
    imageSize?: "small" | "medium" | "large";
    /** When true, SKU/Barcode render under the item title instead of a table column. */
    showBelowItem?: boolean;
  }>;
  selectedCustomFields: Array<{
    id: string;
    name: string;
    width?: number;
    namespace?: string;
    key?: string;
  }>;
  totals: {
    showSubtotal: boolean;
    subtotalLabel: string;
    showQuantity: boolean;
    itemsInTotalLabel: string;
    showTaxLines: boolean;
    showDiscountAmount: boolean;
    discountAmountLabel: string;
    showShippingPrice: boolean;
    shippingPriceLabel: string;
    showVatAmount: boolean;
    vatAmountLabel: string;
    showPaidAmount: boolean;
    paidAmountLabel: string;
    showBalanceDue: boolean;
    balanceDueLabel: string;
    refundedAmountLabel: string;
    paymentStatusStyle: PaymentStatusStyle;
    /** @deprecated Prefer showDiscountAmount */
    showDiscount?: boolean;
    /** @deprecated Prefer discountAmountLabel */
    discountLabel?: string;
    /** @deprecated Prefer showVatAmount */
    showTax?: boolean;
    /** @deprecated Prefer vatAmountLabel */
    taxLabel?: string;
    totalLabel: string;
  };
  notesLabel: string;
  notes: string;
  /**
   * When true, Shopify order note is shown in Notes when the
   * order has one; Other Details “Default notes” is the fallback.
   * Default: false.
   */
  preferShopifyOrderNote: boolean;
  termsLabel: string;
  terms: string;
  showSignature: boolean;
  showStamp: boolean;
};

/** Resolve note body: edited override → Shopify order note → template default. */
export function resolveDocumentNotes(options: {
  savedNote?: string | null;
  orderNote?: string | null;
  defaultNotes: string;
  preferShopifyOrderNote?: boolean;
}): string {
  const saved = options.savedNote?.trim();
  if (saved) return saved;
  const prefer = options.preferShopifyOrderNote === true;
  const shopifyNote = options.orderNote?.trim();
  if (prefer && shopifyNote) return shopifyNote;
  return options.defaultNotes ?? "";
}

export const defaultTemplateAppearance: TemplateAppearance = {
  textColor: "#303030",
  headingColor: "#303030",
  mutedColor: "#737373",
  organizationColor: "#B90128",
  companyColor: "#B90128",
  customerNameColor: "#303030",
  customerDetailsColor: "#303030",
  orderNumberColor: "#303030",
  tableHeaderBackground: "#B90128",
  tableHeaderText: "#FFFFFF",
  tableBorderColor: "#DEDEDE",
  totalHighlightBackground: "#F2F2F2",
  unitPriceColor: "#303030",
  comparePriceColor: "#737373",
  bodyFontSize: 12,
  titleFontSize: 28,
  organizationFontSize: 12,
  organizationDetailsFontSize: 12,
  companyFontSize: 12,
  customerNameFontSize: 12,
  customerDetailsFontSize: 12,
  addressLabelFontSize: 12,
  orderNumberFontSize: 12,
  metadataFontSize: 12,
  tableHeaderFontSize: 12,
  tableBodyFontSize: 12,
  totalsFontSize: 12,
  paymentStatusLabelFontSize: 12,
  paymentStatusValueFontSize: 12,
  taxSummaryTitleFontSize: 12,
  taxSummaryHeaderFontSize: 12,
  taxSummaryBodyFontSize: 12,
  notesLabelFontSize: 12,
  notesBodyFontSize: 12,
  termsLabelFontSize: 12,
  termsBodyFontSize: 12,
  notesLabelColor: "#303030",
  notesBodyColor: "#303030",
  termsLabelColor: "#303030",
  termsBodyColor: "#303030",
  paymentStatusLabelColor: "#B90128",
  paymentStatusValueColor: "#303030",
  paymentStatusBorderColor: "#CFCFCF",
  taxSummaryTitleColor: "#303030",
  taxSummaryHeaderBackground: "#B90128",
  taxSummaryHeaderText: "#FFFFFF",
  taxSummaryTextColor: "#303030",
  taxSummaryBorderColor: "#DEDEDE",
};

function clampAppearanceFontSize(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
) {
  const size = Number(value);
  return Number.isFinite(size) ? Math.min(max, Math.max(min, size)) : fallback;
}

export function appearanceCssVars(
  appearance: TemplateAppearance,
): Record<string, string> {
  return {
    color: appearance.textColor,
    fontSize: `${appearance.bodyFontSize}px`,
    ["--doc-text-color"]: appearance.textColor,
    ["--doc-heading-color"]: appearance.headingColor,
    ["--doc-muted-color"]: appearance.mutedColor,
    ["--doc-organization-color"]: appearance.organizationColor,
    ["--doc-company-color"]: appearance.companyColor,
    ["--doc-customer-name-color"]:
      appearance.customerNameColor ?? appearance.textColor,
    ["--doc-customer-details-color"]:
      appearance.customerDetailsColor ?? appearance.textColor,
    ["--doc-order-number-color"]: appearance.orderNumberColor,
    ["--doc-title-size"]: `${appearance.titleFontSize}px`,
    ["--doc-organization-size"]: `${appearance.organizationFontSize}px`,
    ["--doc-organization-details-size"]: `${appearance.organizationDetailsFontSize ?? appearance.bodyFontSize}px`,
    ["--doc-company-size"]: `${appearance.companyFontSize}px`,
    ["--doc-customer-name-size"]: `${appearance.customerNameFontSize}px`,
    ["--doc-customer-details-size"]: `${appearance.customerDetailsFontSize}px`,
    ["--doc-address-label-size"]: `${appearance.addressLabelFontSize ?? appearance.bodyFontSize}px`,
    ["--doc-order-number-size"]: `${appearance.orderNumberFontSize}px`,
    ["--doc-metadata-size"]: `${appearance.metadataFontSize}px`,
    ["--doc-table-header-size"]: `${appearance.tableHeaderFontSize}px`,
    ["--doc-table-body-size"]: `${appearance.tableBodyFontSize}px`,
    ["--doc-totals-size"]: `${appearance.totalsFontSize}px`,
    ["--doc-payment-status-label-size"]: `${appearance.paymentStatusLabelFontSize ?? appearance.totalsFontSize}px`,
    ["--doc-payment-status-value-size"]: `${appearance.paymentStatusValueFontSize ?? appearance.totalsFontSize}px`,
    ["--doc-payment-status-label-color"]:
      appearance.paymentStatusLabelColor ?? appearance.organizationColor,
    ["--doc-payment-status-value-color"]:
      appearance.paymentStatusValueColor ?? appearance.textColor,
    ["--doc-payment-status-border"]:
      appearance.paymentStatusBorderColor ?? appearance.tableBorderColor,
    ["--doc-tax-summary-title-size"]: `${appearance.taxSummaryTitleFontSize ?? appearance.tableHeaderFontSize}px`,
    ["--doc-tax-summary-header-size"]: `${appearance.taxSummaryHeaderFontSize ?? appearance.tableHeaderFontSize}px`,
    ["--doc-tax-summary-body-size"]: `${appearance.taxSummaryBodyFontSize ?? appearance.tableBodyFontSize}px`,
    ["--doc-notes-label-size"]: `${appearance.notesLabelFontSize}px`,
    ["--doc-notes-body-size"]: `${appearance.notesBodyFontSize}px`,
    ["--doc-terms-label-size"]: `${appearance.termsLabelFontSize}px`,
    ["--doc-terms-body-size"]: `${appearance.termsBodyFontSize}px`,
    ["--doc-notes-label-color"]: appearance.notesLabelColor,
    ["--doc-notes-body-color"]: appearance.notesBodyColor,
    ["--doc-terms-label-color"]: appearance.termsLabelColor,
    ["--doc-terms-body-color"]: appearance.termsBodyColor,
    ["--doc-tax-summary-title-color"]:
      appearance.taxSummaryTitleColor ?? appearance.headingColor,
    ["--doc-tax-summary-header-bg"]:
      appearance.taxSummaryHeaderBackground ?? appearance.tableHeaderBackground,
    ["--doc-tax-summary-header-text"]:
      appearance.taxSummaryHeaderText ?? appearance.tableHeaderText,
    ["--doc-tax-summary-text-color"]:
      appearance.taxSummaryTextColor ?? appearance.textColor,
    ["--doc-tax-summary-border"]:
      appearance.taxSummaryBorderColor ?? appearance.tableBorderColor,
    ["--doc-table-header-bg"]: appearance.tableHeaderBackground,
    ["--doc-table-header-text"]: appearance.tableHeaderText,
    ["--doc-table-border"]: appearance.tableBorderColor,
    ["--doc-total-bg"]: appearance.totalHighlightBackground,
    ["--doc-unit-price-color"]:
      appearance.unitPriceColor ?? appearance.textColor,
    ["--doc-compare-price-color"]:
      appearance.comparePriceColor ?? appearance.mutedColor,
  };
}

export type CustomerOrderListItem = {
  id: string;
  name: string;
  documentNumber: string | null;
  customer: string;
  createdAt: string;
  total: string;
  /** Shopify totalRefundedSet — used as Credit Total on credit-note lists. */
  refundedTotal?: string;
  currencyCode: string;
  paymentStatus: string | null;
  invoiced: boolean;
  packingSlip?: boolean;
};

export type SalesOrderDocumentData = {
  id: string;
  /** Shopify order name, e.g. #1008 */
  name: string;
  /** Template sales-order document number, e.g. SO-0001 */
  documentNumber?: string;
  /**
   * Billoxi sales-order number (SO-…) shown as Ref# when enabled.
   * Shopify order name stays on `name` (e.g. #1013).
   */
  referenceNumber?: string;
  /**
   * ISO date used for the document date line (e.g. invoice date).
   * Falls back to createdAt when omitted.
   */
  documentDate?: string;
  createdAt: string;
  /** Formatted expected shipment / fulfill-by date when available. */
  expectedShipmentDate: string;
  /** Payment gateway / method label, e.g. "Shopify Payments". */
  paymentMethod: string;
  email: string | null;
  phone: string | null;
  customerId: string | null;
  customerName: string;
  billing: {
    company: string;
    companyId: string;
    name: string;
    address: string[];
    phone: string;
    email: string;
    taxId: string;
    vatNumber: string;
    metafields?: Record<string, string>;
  };
  shipping: {
    company: string;
    companyId: string;
    name: string;
    address: string[];
    phone: string;
    email: string;
    taxId: string;
    vatNumber: string;
    metafields?: Record<string, string>;
  };
  /** Shopify customer / B2B company details for the Customer Details column. */
  customer: {
    company: string;
    companyId: string;
    name: string;
    address: string[];
    phone: string;
    email: string;
    taxId: string;
    vatNumber: string;
    /** Customer metafield values keyed by `namespace.key`. */
    metafields: Record<string, string>;
  };
  terms: string;
  /** Shopify Admin order note (`order.note`), when present. */
  orderNote: string;
  lineItems: Array<{
    /** Shopify line item GID when the current mapper captured it. */
    id?: string;
    title: string;
    /** Variant label, e.g. "Large / Red". Empty for default variant. */
    variantTitle: string;
    /** Product / variant image URL when available. */
    imageUrl: string;
    quantity: string;
    rate: string;
    /** Variant compare-at price when available. */
    compareAtPrice: string;
    discount: string;
    /** Line discount as percent of original line total, e.g. "10.00%". */
    discountPercentage: string;
    /** Combined line tax rate, e.g. "20.00%". */
    taxPercentage: string;
    /** Total tax allocated to the line. */
    taxAmount: string;
    /** Current Sales Order line discount could not be established. */
    discountUnknown?: boolean;
    /** Current Sales Order line tax could not be established. */
    taxUnknown?: boolean;
    amount: string;
    sku: string;
    /** Variant barcode (ISBN, UPC, GTIN, etc.). */
    barcode: string;
  }>;
  subtotal: string;
  discount: string;
  shippingPrice: string;
  tax: string;
  total: string;
  /** Amount already paid / received on the order. */
  paidAmount: string;
  /** Remaining balance due. */
  balanceDue: string;
  /** Amount refunded to the customer (from Shopify totalRefundedSet). */
  refundedAmount: string;
  /** Shopify financial status, e.g. PAID, REFUNDED. */
  financialStatus?: string | null;
  /** Shopify Order.test. Used only as server-side test-invoice evidence. */
  shopifyTestOrder?: boolean | null;
  /** Persisted issuance scope — independent of the merchant UI mode. */
  numberingScope?: "live" | "test" | null;
  currencyCode: string;
  /** Grouped tax rows for the optional tax summary table. */
  taxSummary: Array<{
    title: string;
    rate: string;
    taxableAmount: string;
    taxAmount: string;
  }>;
  /** Store pickup / in-store fulfillment — Ship To is omitted on the document. */
  isStorePickup?: boolean;
  /** Checkout shipping / delivery option name (shipping line or fulfillment method). */
  deliveryMethodName?: string;
  /**
   * Set when current Sales Order totals cannot be reconciled to Shopify.
   * Historical issued documents leave this unset.
   */
  syncWarning?: string;
  /** Non-blocking current Sales Order limitation, such as unknown line discounts. */
  syncLimitation?: string;
  /** True when the displayed current Sales Order breakdown does not reconcile. */
  reconciliationFailed?: boolean;
  /** ISO timestamp of the last successful Shopify current-order read. */
  refreshedAt?: string;
};

/** Bump when premium presets get new per-template colors / look. */
export const PREMIUM_DESIGN_VERSION = 6;
export const DEFAULT_SALES_ORDER_TEMPLATE_ID = "sales-standard";
export const SALES_ORDER_TEMPLATE_STORAGE_KEY =
  "invoice-app:selected-template:sales-order";

/** Visual layout modifier applied via `.live-document--{layout}` CSS. */
export type SalesOrderLayoutStyle =
  | "standard"
  | "modern"
  | "classic"
  | "compact"
  | "minimal"
  | "european"
  | "japanese"
  | "bold"
  | "professional"
  | "studio"
  | "horizon"
  | "ledger"
  | "folio"
  | "spectrum"
  | "apex";

/** Per-template admin options — only listed controls appear in the editor. */
export type TemplateAdminCapabilities = {
  /** Table → Show Image / image size */
  productImages: boolean;
  /** Transaction → Logo position control */
  logoPosition: boolean;
  logoPositions?: readonly SalesOrderLogoPosition[];
  /** Transaction → Details box style (Order Date / Ref# / Payment) */
  metaStyle: boolean;
  metaStyles?: readonly SalesOrderMetaStyle[];
  /** Total → payment status style radios (subset). Empty/omit = all. */
  paymentStatusStyles?: readonly PaymentStatusStyle[];
  /** Total → Tax Summary table controls */
  taxSummary?: boolean;
  /** Total → Paid Amount / Balance Due toggles */
  paymentAmounts?: boolean;
};

export type SalesOrderTemplatePreset = {
  id: string;
  name: string;
  description: string;
  accent: string;
  alignment: "left" | "center" | "right";
  layout: SalesOrderLayoutStyle;
  logoPosition: SalesOrderLogoPosition;
  metaStyle: SalesOrderMetaStyle;
  admin: TemplateAdminCapabilities;
  showProductImages?: boolean;
  productImageSize?: "small" | "medium" | "large";
  /** Tax Summary table on by default (classic / european / professional only). */
  showTaxSummary?: boolean;
  /** Premium templates: Paid Amount row on by default. */
  showPaidAmount?: boolean;
  /** Premium templates: Balance Due row on by default. */
  showBalanceDue?: boolean;
  fontFamily: string;
  backgroundColor: string;
  paymentStatusStyle: PaymentStatusStyle;
  logoSize?: number;
  margins?: Partial<TemplateEditorSettings["margins"]>;
  appearance: Partial<TemplateAppearance>;
};

function brandAppearance(
  brand: string,
  overrides: Partial<TemplateAppearance> = {},
): Partial<TemplateAppearance> {
  return {
    organizationColor: brand,
    companyColor: brand,
    tableHeaderBackground: brand,
    tableHeaderText: "#FFFFFF",
    taxSummaryHeaderBackground: brand,
    taxSummaryHeaderText: "#FFFFFF",
    paymentStatusLabelColor: brand,
    ...overrides,
  };
}

function adminCaps(
  partial: TemplateAdminCapabilities,
): TemplateAdminCapabilities {
  return partial;
}

/** 15 premium sales-order designs — distinct layouts; admin options gated per template. */
export const SALES_ORDER_TEMPLATE_PRESETS: readonly SalesOrderTemplatePreset[] =
  [
    {
      id: "sales-standard",
      name: "Standard",
      description: "Original sales order layout — your saved settings stay as set.",
      accent: "#B90128",
      alignment: "right",
      layout: "standard",
      logoPosition: "left",
      metaStyle: "boxed",
      // Keep Standard unchanged: no extra design controls; use classic defaults.
      admin: adminCaps({
        productImages: true,
        logoPosition: false,
        metaStyle: false,
        taxSummary: true,
        paymentAmounts: true,
      }),
      showProductImages: false,
      showPaidAmount: false,
      showBalanceDue: true,
      fontFamily: "Inter, system-ui, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "inTotals",
      appearance: brandAppearance("#B90128"),
    },
    {
      id: "sales-modern",
      name: "Modern",
      description: "Accent bar header, product images, and paid/due amounts.",
      accent: "#2563EB",
      alignment: "right",
      layout: "modern",
      logoPosition: "left",
      metaStyle: "card",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "boxed", "strip"],
        paymentStatusStyles: ["boxed", "inTotals", "splitPanels"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#2563EB", {
        textColor: "#1E293B",
        headingColor: "#0F172A",
        mutedColor: "#64748B",
        totalHighlightBackground: "#EFF6FF",
        tableBorderColor: "#DBEAFE",
        paymentStatusBorderColor: "#93C5FD",
        taxSummaryBorderColor: "#BFDBFE",
      }),
    },
    {
      id: "sales-classic",
      name: "Classic",
      description: "Editorial serif with full tax summary and balances.",
      accent: "#171717",
      alignment: "left",
      layout: "classic",
      logoPosition: "right",
      metaStyle: "plain",
      admin: adminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["plain", "outline"],
        paymentStatusStyles: ["underTotal", "inTotals"],
        taxSummary: true,
        paymentAmounts: true,
      }),
      showProductImages: false,
      showTaxSummary: true,
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "Georgia, 'Times New Roman', serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#171717", {
        textColor: "#262626",
        headingColor: "#0A0A0A",
        mutedColor: "#737373",
        tableBorderColor: "#D4D4D4",
        totalHighlightBackground: "#FAFAFA",
        tableHeaderBackground: "#171717",
        taxSummaryHeaderBackground: "#171717",
        paymentStatusLabelColor: "#171717",
      }),
    },
    {
      id: "sales-compact",
      name: "Compact",
      description: "Dense premium layout with thumbs and payment status.",
      accent: "#D97706",
      alignment: "center",
      layout: "compact",
      logoPosition: "left",
      metaStyle: "outline",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["outline", "plain", "boxed"],
        paymentStatusStyles: ["inTotals", "underTotal", "boxed"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "small",
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "inTotals",
      logoSize: 36,
      appearance: brandAppearance("#D97706", {
        textColor: "#292524",
        headingColor: "#78350F",
        mutedColor: "#A8A29E",
        totalHighlightBackground: "#FFFBEB",
        tableBorderColor: "#FDE68A",
      }),
    },
    {
      id: "sales-minimal",
      name: "Minimal",
      description: "Soft ocean accents, airy spacing, and a calm totals block.",
      accent: "#0E7490",
      alignment: "left",
      layout: "minimal",
      logoPosition: "left",
      metaStyle: "card",
      admin: adminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "plain", "outline"],
        paymentStatusStyles: ["inTotals", "underTotal", "boxed"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: false,
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "inTotals",
      appearance: brandAppearance("#0E7490", {
        organizationColor: "#155E75",
        companyColor: "#0F172A",
        textColor: "#334155",
        headingColor: "#0F172A",
        mutedColor: "#94A3B8",
        orderNumberColor: "#0E7490",
        customerNameColor: "#0F172A",
        tableHeaderBackground: "#0E7490",
        tableHeaderText: "#FFFFFF",
        tableBorderColor: "#CBD5E1",
        totalHighlightBackground: "#ECFEFF",
        unitPriceColor: "#0F172A",
        comparePriceColor: "#94A3B8",
        paymentStatusLabelColor: "#0E7490",
        paymentStatusBorderColor: "#67E8F9",
        taxSummaryHeaderBackground: "#ECFEFF",
        taxSummaryHeaderText: "#155E75",
        taxSummaryBorderColor: "#A5F3FC",
      }),
    },
    {
      id: "sales-european",
      name: "European",
      description: "Logo right / title left — tax summary + balance banner.",
      accent: "#0F766E",
      alignment: "left",
      layout: "european",
      logoPosition: "right",
      metaStyle: "outline",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["outline", "boxed", "card"],
        paymentStatusStyles: ["balanceBanner", "underTotal", "inTotals"],
        taxSummary: true,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: true,
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'Open Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "balanceBanner",
      appearance: brandAppearance("#0F766E", {
        textColor: "#134E4A",
        headingColor: "#134E4A",
        mutedColor: "#5F8F8A",
        totalHighlightBackground: "#F0FDFA",
        tableBorderColor: "#99F6E4",
        paymentStatusBorderColor: "#2DD4BF",
      }),
    },
    {
      id: "sales-japanese",
      name: "Japanese",
      description: "Centered premium layout with boxed payment status.",
      accent: "#4F46E5",
      alignment: "center",
      layout: "japanese",
      logoPosition: "center",
      metaStyle: "boxed",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["center", "left", "right"],
        metaStyle: true,
        metaStyles: ["boxed", "plain", "card"],
        paymentStatusStyles: ["boxed", "inTotals", "splitPanels"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#4F46E5", {
        textColor: "#312E81",
        headingColor: "#312E81",
        mutedColor: "#818CF8",
        totalHighlightBackground: "#EEF2FF",
        tableBorderColor: "#C7D2FE",
      }),
    },
    {
      id: "sales-bold",
      name: "Bold",
      description: "Color title band with inverted details and balances.",
      accent: "#DC2626",
      alignment: "left",
      layout: "bold",
      logoPosition: "right",
      metaStyle: "inverted",
      admin: adminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["inverted", "strip", "boxed"],
        paymentStatusStyles: ["balanceBanner", "boxed", "inTotals"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: false,
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'Work Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "balanceBanner",
      appearance: brandAppearance("#DC2626", {
        textColor: "#1C1917",
        headingColor: "#18181B",
        mutedColor: "#A8A29E",
        totalHighlightBackground: "#FEF2F2",
        tableBorderColor: "#FECACA",
      }),
    },
    {
      id: "sales-professional",
      name: "Professional",
      description: "Navy B2B with tax summary, paid & balance due.",
      accent: "#1E3A8A",
      alignment: "left",
      layout: "professional",
      logoPosition: "right",
      metaStyle: "card",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "outline", "boxed"],
        paymentStatusStyles: ["underTotal", "inTotals", "splitPanels"],
        taxSummary: true,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: true,
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#1E3A8A", {
        textColor: "#1E293B",
        headingColor: "#0F172A",
        mutedColor: "#64748B",
        tableBorderColor: "#BFDBFE",
        totalHighlightBackground: "#EFF6FF",
        paymentStatusLabelColor: "#1E3A8A",
      }),
    },
    {
      id: "sales-studio",
      name: "Studio",
      description: "Violet title with logo top-right and payment panels.",
      accent: "#7C3AED",
      alignment: "left",
      layout: "studio",
      logoPosition: "right",
      metaStyle: "strip",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["strip", "card", "boxed"],
        paymentStatusStyles: ["boxed", "splitPanels", "inTotals"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'Work Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#7C3AED", {
        textColor: "#1E1B4B",
        headingColor: "#4C1D95",
        mutedColor: "#A78BFA",
        totalHighlightBackground: "#F5F3FF",
        tableBorderColor: "#DDD6FE",
      }),
    },
    {
      id: "sales-horizon",
      name: "Horizon",
      description: "Full-width banner title with payment totals.",
      accent: "#EA580C",
      alignment: "center",
      layout: "horizon",
      logoPosition: "left",
      metaStyle: "plain",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: false,
        paymentStatusStyles: ["inTotals", "underTotal", "balanceBanner"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "inTotals",
      appearance: brandAppearance("#EA580C", {
        textColor: "#292524",
        headingColor: "#9A3412",
        mutedColor: "#FB923C",
        totalHighlightBackground: "#FFF7ED",
        tableBorderColor: "#FED7AA",
      }),
    },
    {
      id: "sales-ledger",
      name: "Ledger",
      description: "Formal ledger with under-total dues.",
      accent: "#3F6212",
      alignment: "left",
      layout: "ledger",
      logoPosition: "right",
      metaStyle: "plain",
      admin: adminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: false,
        paymentStatusStyles: ["underTotal", "inTotals", "boxed"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: false,
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'Source Serif 4', Georgia, serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#3F6212", {
        textColor: "#1A2E05",
        headingColor: "#1A2E05",
        mutedColor: "#65A30D",
        tableHeaderBackground: "#365314",
        totalHighlightBackground: "#F7FEE7",
        tableBorderColor: "#BEF264",
      }),
    },
    {
      id: "sales-folio",
      name: "Folio",
      description: "Display serif title with split payment panels.",
      accent: "#BE185D",
      alignment: "left",
      layout: "folio",
      logoPosition: "right",
      metaStyle: "card",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "outline", "strip"],
        paymentStatusStyles: ["splitPanels", "boxed", "inTotals"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'Playfair Display', Georgia, serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "splitPanels",
      appearance: brandAppearance("#BE185D", {
        textColor: "#500724",
        headingColor: "#831843",
        mutedColor: "#9D174D",
        totalHighlightBackground: "#FDF2F8",
        tableBorderColor: "#FBCFE8",
      }),
    },
    {
      id: "sales-spectrum",
      name: "Spectrum",
      description: "Sky dual-tone accents, large images, and balance banner.",
      accent: "#0284C7",
      alignment: "right",
      layout: "spectrum",
      logoPosition: "left",
      metaStyle: "strip",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["strip", "card", "inverted"],
        paymentStatusStyles: ["balanceBanner", "boxed", "splitPanels"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "large",
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'Nunito Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "balanceBanner",
      appearance: brandAppearance("#0284C7", {
        textColor: "#0C4A6E",
        headingColor: "#075985",
        mutedColor: "#64748B",
        totalHighlightBackground: "#F0F9FF",
        tableBorderColor: "#7DD3FC",
        paymentStatusBorderColor: "#38BDF8",
      }),
    },
    {
      id: "sales-apex",
      name: "Apex",
      description: "Indigo accents with inverted payment dues.",
      accent: "#4338CA",
      alignment: "left",
      layout: "apex",
      logoPosition: "right",
      metaStyle: "inverted",
      admin: adminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["inverted", "card", "strip"],
        paymentStatusStyles: ["balanceBanner", "boxed", "underTotal"],
        taxSummary: false,
        paymentAmounts: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showPaidAmount: true,
      showBalanceDue: true,
      fontFamily: "'Work Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "balanceBanner",
      appearance: brandAppearance("#4338CA", {
        textColor: "#1E1B4B",
        headingColor: "#1E1B4B",
        mutedColor: "#818CF8",
        totalHighlightBackground: "#EEF2FF",
        tableBorderColor: "#A5B4FC",
      }),
    },
  ];

/** 15 invoice designs — modern, European, and classic business styles. */
export const INVOICE_TEMPLATE_PRESETS: readonly SalesOrderTemplatePreset[] = [
  {
    id: "invoice-professional",
    name: "Professional",
    description: "Navy B2B invoice with card meta and under-total dues.",
    accent: "#1E3A8A",
    alignment: "left",
    layout: "professional",
    logoPosition: "right",
    metaStyle: "card",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["card", "outline", "boxed"],
      paymentStatusStyles: ["underTotal", "inTotals", "splitPanels"],
      taxSummary: true,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "medium",
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "underTotal",
    appearance: brandAppearance("#1E3A8A", {
      textColor: "#1E293B",
      headingColor: "#0F172A",
      mutedColor: "#64748B",
      tableBorderColor: "#BFDBFE",
      totalHighlightBackground: "#EFF6FF",
      paymentStatusLabelColor: "#1E3A8A",
    }),
  },
  {
    id: "invoice-modern",
    name: "Modern",
    description: "Clean blue accent bar with product images and boxed dues.",
    accent: "#2563EB",
    alignment: "right",
    layout: "modern",
    logoPosition: "left",
    metaStyle: "card",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["card", "boxed", "strip"],
      paymentStatusStyles: ["boxed", "inTotals", "underTotal"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "medium",
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "boxed",
    appearance: brandAppearance("#2563EB", {
      textColor: "#1E293B",
      headingColor: "#0F172A",
      mutedColor: "#64748B",
      totalHighlightBackground: "#EFF6FF",
      tableBorderColor: "#DBEAFE",
      paymentStatusBorderColor: "#93C5FD",
    }),
  },
  {
    id: "invoice-european",
    name: "European",
    description: "EU-style layout — logo right, tax summary, balance banner.",
    accent: "#0F766E",
    alignment: "left",
    layout: "european",
    logoPosition: "right",
    metaStyle: "outline",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["outline", "boxed", "card"],
      paymentStatusStyles: ["balanceBanner", "underTotal", "inTotals"],
      taxSummary: true,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "medium",
    showTaxSummary: true,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'Open Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "balanceBanner",
    appearance: brandAppearance("#0F766E", {
      textColor: "#134E4A",
      headingColor: "#134E4A",
      mutedColor: "#5F8F8A",
      totalHighlightBackground: "#F0FDFA",
      tableBorderColor: "#99F6E4",
      paymentStatusBorderColor: "#2DD4BF",
    }),
  },
  {
    id: "invoice-classic",
    name: "Classic",
    description: "Editorial European serif with formal tax summary.",
    accent: "#171717",
    alignment: "left",
    layout: "classic",
    logoPosition: "right",
    metaStyle: "plain",
    admin: adminCaps({
      productImages: false,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["plain", "outline"],
      paymentStatusStyles: ["underTotal", "inTotals"],
      taxSummary: true,
      paymentAmounts: true,
    }),
    showProductImages: false,
    showTaxSummary: true,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "Georgia, 'Times New Roman', serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "underTotal",
    appearance: brandAppearance("#171717", {
      textColor: "#262626",
      headingColor: "#0A0A0A",
      mutedColor: "#737373",
      tableBorderColor: "#D4D4D4",
      totalHighlightBackground: "#FAFAFA",
      tableHeaderBackground: "#171717",
      taxSummaryHeaderBackground: "#171717",
      paymentStatusLabelColor: "#171717",
    }),
  },
  {
    id: "invoice-compact",
    name: "Compact",
    description: "Dense amber layout for multi-line invoices.",
    accent: "#D97706",
    alignment: "center",
    layout: "compact",
    logoPosition: "left",
    metaStyle: "outline",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["outline", "plain", "boxed"],
      paymentStatusStyles: ["inTotals", "underTotal", "boxed"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "small",
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "inTotals",
    logoSize: 36,
    appearance: brandAppearance("#D97706", {
      textColor: "#292524",
      headingColor: "#78350F",
      mutedColor: "#A8A29E",
      totalHighlightBackground: "#FFFBEB",
      tableBorderColor: "#FDE68A",
    }),
  },
  {
    id: "invoice-minimal",
    name: "Minimal",
    description: "Soft Nordic accents and airy spacing.",
    accent: "#0E7490",
    alignment: "left",
    layout: "minimal",
    logoPosition: "left",
    metaStyle: "card",
    admin: adminCaps({
      productImages: false,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["card", "plain", "outline"],
      paymentStatusStyles: ["inTotals", "underTotal", "boxed"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: false,
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "inTotals",
    appearance: brandAppearance("#0E7490", {
      organizationColor: "#155E75",
      companyColor: "#0F172A",
      textColor: "#334155",
      headingColor: "#0F172A",
      mutedColor: "#94A3B8",
      orderNumberColor: "#0E7490",
      tableHeaderBackground: "#0E7490",
      tableBorderColor: "#CBD5E1",
      totalHighlightBackground: "#ECFEFF",
      paymentStatusLabelColor: "#0E7490",
      paymentStatusBorderColor: "#67E8F9",
    }),
  },
  {
    id: "invoice-standard",
    name: "Standard",
    description: "Simple everyday invoice — clear and familiar.",
    accent: "#B90128",
    alignment: "right",
    layout: "standard",
    logoPosition: "left",
    metaStyle: "boxed",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["boxed", "card", "outline"],
      paymentStatusStyles: ["underTotal", "inTotals"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: false,
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "Inter, system-ui, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "underTotal",
    appearance: brandAppearance("#B90128", {
      totalHighlightBackground: "#FEF2F2",
      tableBorderColor: "#FECACA",
    }),
  },
  {
    id: "invoice-bold",
    name: "Bold",
    description: "Strong red title band with inverted meta details.",
    accent: "#DC2626",
    alignment: "left",
    layout: "bold",
    logoPosition: "right",
    metaStyle: "inverted",
    admin: adminCaps({
      productImages: false,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["inverted", "strip", "boxed"],
      paymentStatusStyles: ["balanceBanner", "boxed", "inTotals"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: false,
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'Work Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "balanceBanner",
    appearance: brandAppearance("#DC2626", {
      textColor: "#1C1917",
      headingColor: "#18181B",
      mutedColor: "#A8A29E",
      totalHighlightBackground: "#FEF2F2",
      tableBorderColor: "#FECACA",
    }),
  },
  {
    id: "invoice-studio",
    name: "Studio",
    description: "Creative violet strip meta and boxed payments.",
    accent: "#7C3AED",
    alignment: "left",
    layout: "studio",
    logoPosition: "right",
    metaStyle: "strip",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["strip", "card", "boxed"],
      paymentStatusStyles: ["boxed", "splitPanels", "inTotals"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "medium",
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'Work Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "boxed",
    appearance: brandAppearance("#7C3AED", {
      textColor: "#1E1B4B",
      headingColor: "#4C1D95",
      mutedColor: "#A78BFA",
      totalHighlightBackground: "#F5F3FF",
      tableBorderColor: "#DDD6FE",
    }),
  },
  {
    id: "invoice-horizon",
    name: "Horizon",
    description: "Full-width warm banner title for retail invoices.",
    accent: "#EA580C",
    alignment: "center",
    layout: "horizon",
    logoPosition: "left",
    metaStyle: "plain",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["plain", "card", "outline"],
      paymentStatusStyles: ["inTotals", "underTotal", "balanceBanner"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "medium",
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "inTotals",
    appearance: brandAppearance("#EA580C", {
      textColor: "#292524",
      headingColor: "#9A3412",
      mutedColor: "#FB923C",
      totalHighlightBackground: "#FFF7ED",
      tableBorderColor: "#FED7AA",
    }),
  },
  {
    id: "invoice-ledger",
    name: "Ledger",
    description: "Formal European ledger with under-total balances.",
    accent: "#3F6212",
    alignment: "left",
    layout: "ledger",
    logoPosition: "right",
    metaStyle: "plain",
    admin: adminCaps({
      productImages: false,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["plain", "outline", "boxed"],
      paymentStatusStyles: ["underTotal", "inTotals", "boxed"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: false,
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'Source Serif 4', Georgia, serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "underTotal",
    appearance: brandAppearance("#3F6212", {
      textColor: "#1A2E05",
      headingColor: "#1A2E05",
      mutedColor: "#65A30D",
      tableHeaderBackground: "#365314",
      totalHighlightBackground: "#F7FEE7",
      tableBorderColor: "#BEF264",
    }),
  },
  {
    id: "invoice-folio",
    name: "Folio",
    description: "Display serif title with split payment panels.",
    accent: "#BE185D",
    alignment: "left",
    layout: "folio",
    logoPosition: "right",
    metaStyle: "card",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["card", "outline", "strip"],
      paymentStatusStyles: ["splitPanels", "boxed", "inTotals"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "medium",
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'Playfair Display', Georgia, serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "splitPanels",
    appearance: brandAppearance("#BE185D", {
      textColor: "#500724",
      headingColor: "#831843",
      mutedColor: "#9D174D",
      totalHighlightBackground: "#FDF2F8",
      tableBorderColor: "#FBCFE8",
    }),
  },
  {
    id: "invoice-spectrum",
    name: "Spectrum",
    description: "Sky dual-tone modern invoice with large images.",
    accent: "#0284C7",
    alignment: "right",
    layout: "spectrum",
    logoPosition: "left",
    metaStyle: "strip",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["strip", "card", "inverted"],
      paymentStatusStyles: ["balanceBanner", "boxed", "splitPanels"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "large",
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'Nunito Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "balanceBanner",
    appearance: brandAppearance("#0284C7", {
      textColor: "#0C4A6E",
      headingColor: "#075985",
      mutedColor: "#64748B",
      totalHighlightBackground: "#F0F9FF",
      tableBorderColor: "#7DD3FC",
      paymentStatusBorderColor: "#38BDF8",
    }),
  },
  {
    id: "invoice-apex",
    name: "Apex",
    description: "Indigo modern invoice with inverted meta and banner dues.",
    accent: "#4338CA",
    alignment: "left",
    layout: "apex",
    logoPosition: "right",
    metaStyle: "inverted",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["left", "right"],
      metaStyle: true,
      metaStyles: ["inverted", "card", "strip"],
      paymentStatusStyles: ["balanceBanner", "boxed", "underTotal"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "medium",
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'Work Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "balanceBanner",
    appearance: brandAppearance("#4338CA", {
      textColor: "#1E1B4B",
      headingColor: "#1E1B4B",
      mutedColor: "#818CF8",
      totalHighlightBackground: "#EEF2FF",
      tableBorderColor: "#A5B4FC",
    }),
  },
  {
    id: "invoice-japanese",
    name: "Japanese",
    description: "Centered modern layout with boxed payment status.",
    accent: "#4F46E5",
    alignment: "center",
    layout: "japanese",
    logoPosition: "center",
    metaStyle: "boxed",
    admin: adminCaps({
      productImages: true,
      logoPosition: true,
      logoPositions: ["center", "left", "right"],
      metaStyle: true,
      metaStyles: ["boxed", "plain", "card"],
      paymentStatusStyles: ["boxed", "inTotals", "splitPanels"],
      taxSummary: false,
      paymentAmounts: true,
    }),
    showProductImages: true,
    productImageSize: "medium",
    showTaxSummary: false,
    showPaidAmount: true,
    showBalanceDue: true,
    fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
    backgroundColor: "#ffffff",
    paymentStatusStyle: "boxed",
    appearance: brandAppearance("#4F46E5", {
      textColor: "#312E81",
      headingColor: "#312E81",
      mutedColor: "#818CF8",
      totalHighlightBackground: "#EEF2FF",
      tableBorderColor: "#C7D2FE",
    }),
  },
];

export const DEFAULT_INVOICE_TEMPLATE_ID = "invoice-professional";

/**
 * 15 draft-order designs — same layouts as invoice, independent Active selection.
 * Ids use `draft-` prefix so Templates → Draft is a first-class document type.
 * No Paid Amount / Balance Due (drafts are not payment documents).
 */
export const DRAFT_TEMPLATE_PRESETS: readonly SalesOrderTemplatePreset[] =
  INVOICE_TEMPLATE_PRESETS.map((preset) => ({
    ...preset,
    id: preset.id.replace(/^invoice-/, "draft-"),
    description: preset.description
      .replace(/\binvoice\b/gi, "draft")
      .replace(/\bInvoice\b/g, "Draft"),
    showPaidAmount: false,
    showBalanceDue: false,
    admin: adminCaps({
      ...preset.admin,
      paymentAmounts: false,
    }),
  }));

export const DEFAULT_DRAFT_TEMPLATE_ID = "draft-professional";

/**
 * 15 return designs — same layouts as invoice, independent Active selection.
 * Ids use `return-` prefix. No Paid Amount / Balance Due.
 */
export const RETURN_TEMPLATE_PRESETS: readonly SalesOrderTemplatePreset[] =
  INVOICE_TEMPLATE_PRESETS.map((preset) => ({
    ...preset,
    id: preset.id.replace(/^invoice-/, "return-"),
    description: preset.description
      .replace(/\binvoice\b/gi, "return")
      .replace(/\bInvoice\b/g, "Return"),
    showPaidAmount: false,
    showBalanceDue: false,
    admin: adminCaps({
      ...preset.admin,
      paymentAmounts: false,
    }),
  }));

export const DEFAULT_RETURN_TEMPLATE_ID = "return-professional";

/** Credit-note admin: logo/meta/images/tax only — no Paid/Balance Due controls. */
function creditAdminCaps(
  partial: Omit<TemplateAdminCapabilities, "paymentAmounts">,
): TemplateAdminCapabilities {
  return adminCaps({
    ...partial,
    paymentAmounts: false,
  });
}

/**
 * 15 modern credit-note designs.
 * Keeps legacy ids (standard / detailed / simple / compact) for shops that
 * already selected them as Active.
 */
export const CREDIT_NOTE_TEMPLATE_PRESETS: readonly SalesOrderTemplatePreset[] =
  [
    {
      id: "credit-professional",
      name: "Professional",
      description: "Navy B2B credit note with card meta and clear totals.",
      accent: "#1E3A8A",
      alignment: "left",
      layout: "professional",
      logoPosition: "right",
      metaStyle: "card",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "outline", "boxed"],
        taxSummary: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#1E3A8A", {
        textColor: "#1E293B",
        headingColor: "#0F172A",
        mutedColor: "#64748B",
        tableBorderColor: "#BFDBFE",
        totalHighlightBackground: "#EFF6FF",
      }),
    },
    {
      id: "credit-modern",
      name: "Modern",
      description: "Clean blue accent for refunds and adjustments.",
      accent: "#2563EB",
      alignment: "right",
      layout: "modern",
      logoPosition: "left",
      metaStyle: "card",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "boxed", "strip"],
        taxSummary: false,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#2563EB", {
        textColor: "#1E293B",
        headingColor: "#0F172A",
        mutedColor: "#64748B",
        totalHighlightBackground: "#EFF6FF",
        tableBorderColor: "#DBEAFE",
      }),
    },
    {
      id: "credit-european",
      name: "European",
      description: "EU-style credit note with tax summary space.",
      accent: "#0F766E",
      alignment: "left",
      layout: "european",
      logoPosition: "right",
      metaStyle: "outline",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["outline", "boxed", "card"],
        taxSummary: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: true,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Open Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#0F766E", {
        textColor: "#134E4A",
        headingColor: "#134E4A",
        mutedColor: "#5F8F8A",
        totalHighlightBackground: "#F0FDFA",
        tableBorderColor: "#99F6E4",
      }),
    },
    {
      id: "credit-classic",
      name: "Classic",
      description: "Formal serif layout for accounting-led refunds.",
      accent: "#171717",
      alignment: "left",
      layout: "classic",
      logoPosition: "right",
      metaStyle: "plain",
      admin: creditAdminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["plain", "outline"],
        taxSummary: true,
      }),
      showProductImages: false,
      showTaxSummary: true,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "Georgia, 'Times New Roman', serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#171717", {
        textColor: "#262626",
        headingColor: "#0A0A0A",
        mutedColor: "#737373",
        tableBorderColor: "#D4D4D4",
        totalHighlightBackground: "#FAFAFA",
      }),
    },
    {
      id: "credit-compact",
      name: "Compact",
      description: "A concise layout for quick adjustments.",
      accent: "#D97706",
      alignment: "center",
      layout: "compact",
      logoPosition: "left",
      metaStyle: "outline",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["outline", "plain", "boxed"],
        taxSummary: false,
      }),
      showProductImages: true,
      productImageSize: "small",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "inTotals",
      logoSize: 36,
      appearance: brandAppearance("#D97706", {
        textColor: "#292524",
        headingColor: "#78350F",
        mutedColor: "#A8A29E",
        totalHighlightBackground: "#FFFBEB",
        tableBorderColor: "#FDE68A",
      }),
    },
    {
      id: "credit-minimal",
      name: "Minimal",
      description: "Airy Nordic layout for clean credit notes.",
      accent: "#0E7490",
      alignment: "left",
      layout: "minimal",
      logoPosition: "left",
      metaStyle: "card",
      admin: creditAdminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "plain", "outline"],
        taxSummary: false,
      }),
      showProductImages: false,
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "inTotals",
      appearance: brandAppearance("#0E7490", {
        textColor: "#334155",
        headingColor: "#0F172A",
        mutedColor: "#94A3B8",
        totalHighlightBackground: "#ECFEFF",
        tableBorderColor: "#CBD5E1",
      }),
    },
    {
      id: "credit-standard",
      name: "Standard",
      description: "A clear layout for refunds and adjustments.",
      accent: "#B90128",
      alignment: "left",
      layout: "standard",
      logoPosition: "left",
      metaStyle: "boxed",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["boxed", "card", "outline"],
        taxSummary: false,
      }),
      showProductImages: false,
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "Inter, system-ui, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#B90128", {
        totalHighlightBackground: "#FEF2F2",
        tableBorderColor: "#FECACA",
      }),
    },
    {
      id: "credit-bold",
      name: "Bold",
      description: "Strong rose title band for high-visibility credits.",
      accent: "#DC2626",
      alignment: "left",
      layout: "bold",
      logoPosition: "right",
      metaStyle: "inverted",
      admin: creditAdminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["inverted", "strip", "boxed"],
        taxSummary: false,
      }),
      showProductImages: false,
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Work Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "balanceBanner",
      appearance: brandAppearance("#DC2626", {
        textColor: "#450A0A",
        headingColor: "#7F1D1D",
        mutedColor: "#F87171",
        totalHighlightBackground: "#FEF2F2",
        tableBorderColor: "#FECACA",
      }),
    },
    {
      id: "credit-studio",
      name: "Studio",
      description: "Soft violet studio look for branded credit notes.",
      accent: "#7C3AED",
      alignment: "left",
      layout: "studio",
      logoPosition: "left",
      metaStyle: "strip",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["strip", "card", "boxed"],
        taxSummary: false,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Outfit', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#7C3AED", {
        textColor: "#1E1B4B",
        headingColor: "#4C1D95",
        mutedColor: "#A78BFA",
        totalHighlightBackground: "#F5F3FF",
        tableBorderColor: "#DDD6FE",
      }),
    },
    {
      id: "credit-horizon",
      name: "Horizon",
      description: "Wide cyan header for marketplace refunds.",
      accent: "#0891B2",
      alignment: "left",
      layout: "horizon",
      logoPosition: "left",
      metaStyle: "card",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "outline", "plain"],
        taxSummary: false,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Manrope', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#0891B2", {
        textColor: "#164E63",
        headingColor: "#155E75",
        mutedColor: "#67E8F9",
        totalHighlightBackground: "#ECFEFF",
        tableBorderColor: "#A5F3FC",
      }),
    },
    {
      id: "credit-ledger",
      name: "Ledger",
      description: "Accounting-forward layout with outline meta.",
      accent: "#334155",
      alignment: "left",
      layout: "ledger",
      logoPosition: "right",
      metaStyle: "outline",
      admin: creditAdminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["outline", "plain", "boxed"],
        taxSummary: true,
      }),
      showProductImages: false,
      showTaxSummary: true,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "inTotals",
      appearance: brandAppearance("#334155", {
        textColor: "#1E293B",
        headingColor: "#0F172A",
        mutedColor: "#94A3B8",
        totalHighlightBackground: "#F8FAFC",
        tableBorderColor: "#CBD5E1",
      }),
    },
    {
      id: "credit-folio",
      name: "Folio",
      description: "Editorial folio style for premium brand credits.",
      accent: "#9F1239",
      alignment: "left",
      layout: "folio",
      logoPosition: "left",
      metaStyle: "plain",
      admin: creditAdminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["plain", "outline", "card"],
        taxSummary: false,
      }),
      showProductImages: false,
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "Georgia, 'Times New Roman', serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#9F1239", {
        textColor: "#4C0519",
        headingColor: "#881337",
        mutedColor: "#FB7185",
        totalHighlightBackground: "#FFF1F2",
        tableBorderColor: "#FECDD3",
      }),
    },
    {
      id: "credit-spectrum",
      name: "Spectrum",
      description: "Indigo spectrum accents for multi-line credits.",
      accent: "#4F46E5",
      alignment: "left",
      layout: "spectrum",
      logoPosition: "left",
      metaStyle: "boxed",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["boxed", "card", "strip"],
        taxSummary: false,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Space Grotesk', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#4F46E5", {
        textColor: "#312E81",
        headingColor: "#312E81",
        mutedColor: "#818CF8",
        totalHighlightBackground: "#EEF2FF",
        tableBorderColor: "#C7D2FE",
      }),
    },
    {
      id: "credit-simple",
      name: "Simple",
      description: "A lightweight credit note layout.",
      accent: "#2c6ecb",
      alignment: "center",
      layout: "apex",
      logoPosition: "right",
      metaStyle: "card",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "outline", "boxed"],
        taxSummary: false,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Sora', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#2c6ecb", {
        textColor: "#1E293B",
        headingColor: "#1E3A8A",
        mutedColor: "#64748B",
        totalHighlightBackground: "#EFF6FF",
        tableBorderColor: "#BFDBFE",
      }),
    },
    {
      id: "credit-detailed",
      name: "Detailed",
      description: "Includes extra space for adjustment notes.",
      accent: "#8e4b10",
      alignment: "right",
      layout: "japanese",
      logoPosition: "center",
      metaStyle: "boxed",
      admin: creditAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["center", "left", "right"],
        metaStyle: true,
        metaStyles: ["boxed", "plain", "card"],
        taxSummary: true,
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: true,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#8e4b10", {
        textColor: "#431407",
        headingColor: "#7C2D12",
        mutedColor: "#C2410C",
        totalHighlightBackground: "#FFF7ED",
        tableBorderColor: "#FED7AA",
      }),
    },
  ];

/** Alias kept for older UI copy that referenced Simple. */
export const DEFAULT_CREDIT_NOTE_TEMPLATE_ID = "credit-standard";

/**
 * Packing-slip admin: images/logo/meta only — no paid/balance/tax-summary money controls.
 */
function packingAdminCaps(
  partial: Omit<TemplateAdminCapabilities, "paymentAmounts" | "taxSummary">,
): TemplateAdminCapabilities {
  return adminCaps({
    ...partial,
    paymentAmounts: false,
    taxSummary: false,
  });
}

/**
 * 15 packing-slip designs.
 * Keeps legacy ids (standard / branded / compact / detailed) for existing Active selections.
 */
export const PACKING_SLIP_TEMPLATE_PRESETS: readonly SalesOrderTemplatePreset[] =
  [
    {
      id: "packing-standard",
      name: "Standard",
      description: "Clear packing slip for everyday shipments.",
      accent: "#202223",
      alignment: "left",
      layout: "standard",
      logoPosition: "left",
      metaStyle: "boxed",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["boxed", "plain", "card"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "Inter, system-ui, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#202223", {
        textColor: "#202223",
        headingColor: "#111213",
        mutedColor: "#6D7175",
        tableBorderColor: "#E1E3E5",
        totalHighlightBackground: "#F6F6F7",
      }),
    },
    {
      id: "packing-branded",
      name: "Branded",
      description: "Highlights your brand and delivery details.",
      accent: "#7C3AED",
      alignment: "left",
      layout: "modern",
      logoPosition: "right",
      metaStyle: "card",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "boxed", "strip"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#7C3AED", {
        textColor: "#1E1B4B",
        headingColor: "#4C1D95",
        mutedColor: "#7C3AED",
        tableBorderColor: "#E9D5FF",
        totalHighlightBackground: "#F5F3FF",
      }),
    },
    {
      id: "packing-compact",
      name: "Compact",
      description: "Dense left-aligned layout for high-volume packing.",
      accent: "#008060",
      alignment: "left",
      layout: "compact",
      logoPosition: "left",
      metaStyle: "outline",
      admin: packingAdminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["outline", "plain", "boxed"],
      }),
      showProductImages: false,
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      logoSize: 36,
      appearance: brandAppearance("#008060", {
        textColor: "#0B3D2E",
        headingColor: "#004C3F",
        mutedColor: "#5C8F7B",
        tableBorderColor: "#B7E1D0",
        totalHighlightBackground: "#F1F8F5",
      }),
    },
    {
      id: "packing-detailed",
      name: "Detailed",
      description: "Extra room for shipment and item details.",
      accent: "#005BD3",
      alignment: "right",
      layout: "professional",
      logoPosition: "left",
      metaStyle: "outline",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["outline", "card", "boxed"],
      }),
      showProductImages: true,
      productImageSize: "large",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#005BD3", {
        textColor: "#0A2540",
        headingColor: "#003B8F",
        mutedColor: "#5C6F82",
        tableBorderColor: "#B3D4FF",
        totalHighlightBackground: "#F0F6FF",
      }),
    },
    {
      id: "packing-professional",
      name: "Professional",
      description: "Warehouse-ready navy layout for B2B packs.",
      accent: "#1E3A8A",
      alignment: "left",
      layout: "professional",
      logoPosition: "right",
      metaStyle: "card",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "outline", "boxed"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#1E3A8A", {
        textColor: "#1E293B",
        headingColor: "#0F172A",
        mutedColor: "#64748B",
        tableBorderColor: "#BFDBFE",
        totalHighlightBackground: "#EFF6FF",
      }),
    },
    {
      id: "packing-modern",
      name: "Modern",
      description: "Clean blue accent for fulfillment desks.",
      accent: "#2563EB",
      alignment: "right",
      layout: "modern",
      logoPosition: "left",
      metaStyle: "card",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["card", "boxed", "strip"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'DM Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#2563EB", {
        textColor: "#1E293B",
        headingColor: "#0F172A",
        mutedColor: "#64748B",
        tableBorderColor: "#DBEAFE",
        totalHighlightBackground: "#EFF6FF",
      }),
    },
    {
      id: "packing-european",
      name: "European",
      description: "EU-style slip with clear ship-to hierarchy.",
      accent: "#0F766E",
      alignment: "left",
      layout: "european",
      logoPosition: "right",
      metaStyle: "outline",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["outline", "boxed", "card"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Open Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#0F766E", {
        textColor: "#134E4A",
        headingColor: "#134E4A",
        mutedColor: "#5F8F8A",
        totalHighlightBackground: "#F0FDFA",
        tableBorderColor: "#99F6E4",
      }),
    },
    {
      id: "packing-classic",
      name: "Classic",
      description: "Formal packing list for retail handoffs.",
      accent: "#171717",
      alignment: "left",
      layout: "classic",
      logoPosition: "right",
      metaStyle: "plain",
      admin: packingAdminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["plain", "outline"],
      }),
      showProductImages: false,
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "Georgia, 'Times New Roman', serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#171717", {
        textColor: "#171717",
        headingColor: "#0A0A0A",
        mutedColor: "#737373",
        tableBorderColor: "#D4D4D4",
        totalHighlightBackground: "#FAFAFA",
      }),
    },
    {
      id: "packing-minimal",
      name: "Minimal",
      description: "Sparse layout focused on SKU and quantity.",
      accent: "#525252",
      alignment: "left",
      layout: "minimal",
      logoPosition: "left",
      metaStyle: "plain",
      admin: packingAdminCaps({
        productImages: false,
        logoPosition: true,
        logoPositions: ["left", "center"],
        metaStyle: true,
        metaStyles: ["plain", "outline"],
      }),
      showProductImages: false,
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Inter', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#525252", {
        textColor: "#262626",
        headingColor: "#171717",
        mutedColor: "#737373",
        tableBorderColor: "#E5E5E5",
        totalHighlightBackground: "#FAFAFA",
      }),
    },
    {
      id: "packing-bold",
      name: "Bold",
      description: "High-contrast slip for busy packing stations.",
      accent: "#DC2626",
      alignment: "left",
      layout: "bold",
      logoPosition: "left",
      metaStyle: "inverted",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["inverted", "boxed", "card"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Space Grotesk', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#DC2626", {
        textColor: "#450A0A",
        headingColor: "#7F1D1D",
        mutedColor: "#B91C1C",
        tableBorderColor: "#FECACA",
        totalHighlightBackground: "#FEF2F2",
      }),
    },
    {
      id: "packing-warehouse",
      name: "Warehouse",
      description: "Industrial slate look for pick-and-pack flows.",
      accent: "#475569",
      alignment: "left",
      layout: "professional",
      logoPosition: "left",
      metaStyle: "boxed",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["boxed", "card", "plain"],
      }),
      showProductImages: true,
      productImageSize: "small",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#475569", {
        textColor: "#1E293B",
        headingColor: "#0F172A",
        mutedColor: "#64748B",
        tableBorderColor: "#CBD5E1",
        totalHighlightBackground: "#F8FAFC",
      }),
    },
    {
      id: "packing-express",
      name: "Express",
      description: "Fast-ship accent with clear quantity focus.",
      accent: "#EA580C",
      alignment: "right",
      layout: "modern",
      logoPosition: "right",
      metaStyle: "strip",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["strip", "card", "boxed"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Sora', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#EA580C", {
        textColor: "#7C2D12",
        headingColor: "#9A3412",
        mutedColor: "#C2410C",
        tableBorderColor: "#FED7AA",
        totalHighlightBackground: "#FFF7ED",
      }),
    },
    {
      id: "packing-spectrum",
      name: "Spectrum",
      description: "Indigo spectrum accents for multi-line packs.",
      accent: "#4F46E5",
      alignment: "left",
      layout: "spectrum",
      logoPosition: "left",
      metaStyle: "boxed",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["left", "right"],
        metaStyle: true,
        metaStyles: ["boxed", "card", "strip"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Space Grotesk', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#4F46E5", {
        textColor: "#312E81",
        headingColor: "#312E81",
        mutedColor: "#818CF8",
        totalHighlightBackground: "#EEF2FF",
        tableBorderColor: "#C7D2FE",
      }),
    },
    {
      id: "packing-apex",
      name: "Apex",
      description: "Lightweight slip for quick outbound labels.",
      accent: "#0EA5E9",
      alignment: "center",
      layout: "apex",
      logoPosition: "center",
      metaStyle: "card",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["center", "left", "right"],
        metaStyle: true,
        metaStyles: ["card", "outline", "boxed"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'Sora', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "underTotal",
      appearance: brandAppearance("#0EA5E9", {
        textColor: "#0C4A6E",
        headingColor: "#075985",
        mutedColor: "#0284C7",
        totalHighlightBackground: "#F0F9FF",
        tableBorderColor: "#BAE6FD",
      }),
    },
    {
      id: "packing-fulfillment",
      name: "Fulfillment",
      description: "Detailed pick list style with centered brand mark.",
      accent: "#B45309",
      alignment: "right",
      layout: "japanese",
      logoPosition: "center",
      metaStyle: "boxed",
      admin: packingAdminCaps({
        productImages: true,
        logoPosition: true,
        logoPositions: ["center", "left", "right"],
        metaStyle: true,
        metaStyles: ["boxed", "plain", "card"],
      }),
      showProductImages: true,
      productImageSize: "medium",
      showTaxSummary: false,
      showPaidAmount: false,
      showBalanceDue: false,
      fontFamily: "'IBM Plex Sans', Helvetica, Arial, sans-serif",
      backgroundColor: "#ffffff",
      paymentStatusStyle: "boxed",
      appearance: brandAppearance("#B45309", {
        textColor: "#78350F",
        headingColor: "#92400E",
        mutedColor: "#D97706",
        totalHighlightBackground: "#FFFBEB",
        tableBorderColor: "#FDE68A",
      }),
    },
  ];

export const DEFAULT_PACKING_SLIP_TEMPLATE_ID = "packing-standard";

const ALL_DOCUMENT_TEMPLATE_PRESETS: readonly SalesOrderTemplatePreset[] = [
  ...SALES_ORDER_TEMPLATE_PRESETS,
  ...INVOICE_TEMPLATE_PRESETS,
  ...DRAFT_TEMPLATE_PRESETS,
  ...RETURN_TEMPLATE_PRESETS,
  ...CREDIT_NOTE_TEMPLATE_PRESETS,
  ...PACKING_SLIP_TEMPLATE_PRESETS,
];

const SALES_ORDER_TEMPLATES: Record<string, { name: string }> =
  Object.fromEntries(
    SALES_ORDER_TEMPLATE_PRESETS.map((preset) => [
      preset.id,
      { name: preset.name },
    ]),
  );

/** Resolve a sales-order or invoice layout preset by id. */
export function findTemplatePreset(
  templateId: string,
): SalesOrderTemplatePreset | undefined {
  return ALL_DOCUMENT_TEMPLATE_PRESETS.find(
    (preset) => preset.id === templateId,
  );
}

/** True for any preset-backed template except Classic Standard. */
export function isPremiumTemplatePreset(templateId: string): boolean {
  const preset = findTemplatePreset(templateId);
  return Boolean(preset && preset.id !== "sales-standard");
}

export function getSalesOrderTemplatePreset(
  templateId: string,
): SalesOrderTemplatePreset {
  return (
    findTemplatePreset(templateId) ?? SALES_ORDER_TEMPLATE_PRESETS[0]!
  );
}

export function getTemplateAdminCapabilities(
  templateId: string,
): TemplateAdminCapabilities {
  return getSalesOrderTemplatePreset(templateId).admin;
}

export function salesOrderLayoutStyle(
  templateId: string,
): SalesOrderLayoutStyle {
  return getSalesOrderTemplatePreset(templateId).layout;
}

export function salesOrderLogoPosition(
  templateId: string,
  settings?: Partial<Pick<TemplateEditorSettings, "logoPosition">> | null,
): SalesOrderLogoPosition {
  const preset = getSalesOrderTemplatePreset(templateId);
  const value = settings?.logoPosition;
  if (value === "left" || value === "right" || value === "center") {
    const allowed = preset.admin.logoPositions;
    if (!allowed || allowed.includes(value)) return value;
  }
  return preset.logoPosition;
}

export function salesOrderMetaStyle(
  templateId: string,
  settings?: Partial<Pick<TemplateEditorSettings, "metaStyle">> | null,
): SalesOrderMetaStyle {
  const preset = getSalesOrderTemplatePreset(templateId);
  const value = settings?.metaStyle;
  if (
    value === "boxed" ||
    value === "outline" ||
    value === "plain" ||
    value === "strip" ||
    value === "card" ||
    value === "inverted"
  ) {
    const allowed = preset.admin.metaStyles;
    if (!allowed || allowed.includes(value)) return value;
  }
  return preset.metaStyle;
}

/** True for the base Custom column or an expanded per-metafield column. */
export function isCustomTableColumnKey(key: string): boolean {
  return key === "custom" || key.startsWith("custom:");
}

const CUSTOMER_METAFIELD_DETAIL_PREFIX = "metafield:";

/** Customer Details field backed by a Shopify customer metafield definition. */
export function isCustomerMetafieldDetailKey(key: string): boolean {
  return key.startsWith(CUSTOMER_METAFIELD_DETAIL_PREFIX);
}

export function customerMetafieldDetailKey(namespace: string, key: string) {
  return `${CUSTOMER_METAFIELD_DETAIL_PREFIX}${namespace}.${key}`;
}

export function parseCustomerMetafieldDetailKey(
  detailKey: string,
): { namespace: string; key: string } | null {
  if (!isCustomerMetafieldDetailKey(detailKey)) return null;
  const rest = detailKey.slice(CUSTOMER_METAFIELD_DETAIL_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot <= 0 || dot >= rest.length - 1) return null;
  return {
    namespace: rest.slice(0, dot),
    key: rest.slice(dot + 1),
  };
}

export function customerMetafieldLookupKey(namespace: string, key: string) {
  return `${namespace}.${key}`;
}

export function formatMetafieldDisplayValue(
  value: string | null | undefined,
  type?: string | null,
): string {
  const raw = value?.trim() || "";
  if (!raw) return "";
  const typeName = (type || "").toLowerCase();
  if (typeName.includes("json")) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return Object.entries(parsed as Record<string, unknown>)
          .map(([entryKey, entryValue]) => `${entryKey}: ${String(entryValue)}`)
          .join(", ");
      }
      if (Array.isArray(parsed)) {
        return parsed.map((entry) => String(entry)).join(", ");
      }
    } catch {
      // Fall back to raw value.
    }
  }
  return raw;
}

export function buildCustomerMetafieldValueMap(
  nodes:
    | ReadonlyArray<{
        namespace?: string | null;
        key?: string | null;
        value?: string | null;
        type?: string | null;
      } | null>
    | null
    | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const node of nodes ?? []) {
    if (!node) continue;
    const namespace = node.namespace?.trim();
    const key = node.key?.trim();
    if (!namespace || !key) continue;
    const formatted = formatMetafieldDisplayValue(node.value, node.type);
    if (!formatted) continue;
    map[customerMetafieldLookupKey(namespace, key)] = formatted;
  }
  return map;
}

export function resolveCustomerMetafieldValue(
  party: { metafields?: Record<string, string> },
  detailKey: string,
): string {
  const parsed = parseCustomerMetafieldDetailKey(detailKey);
  if (!parsed) return "";
  return party.metafields?.[customerMetafieldLookupKey(parsed.namespace, parsed.key)] || "";
}

export type DocumentPartyBlock =
  | SalesOrderDocumentData["billing"]
  | SalesOrderDocumentData["customer"];

/** True when at least one enabled field would render content for this party block. */
export function partyBlockHasContent(
  fields: TemplateEditorSettings["billingDetails"],
  party: DocumentPartyBlock,
): boolean {
  for (const field of fields) {
    if (!field.enabled) continue;
    if (field.key === "company" && party.company?.trim()) return true;
    if (field.key === "name" && party.name?.trim()) return true;
    if (field.key === "address" && party.address.length > 0) return true;
    if (field.key === "phone" && party.phone?.trim()) return true;
    if (field.key === "email" && party.email?.trim()) return true;
    if (field.key === "companyId" && party.companyId?.trim()) return true;
    if (field.key === "taxId" && party.taxId?.trim()) return true;
    if (field.key === "vatNumber" && party.vatNumber?.trim()) return true;
    if (isCustomerMetafieldDetailKey(field.key)) {
      if (resolveCustomerMetafieldValue(party, field.key)?.trim()) return true;
    }
  }
  return false;
}

const STORE_PICKUP_DELIVERY_METHODS = new Set(["PICK_UP", "RETAIL"]);

export function isStorePickupDeliveryMethod(
  methodType: string | null | undefined,
): boolean {
  return Boolean(
    methodType && STORE_PICKUP_DELIVERY_METHODS.has(methodType.toUpperCase()),
  );
}

export function isPickupShippingLineTitle(
  title: string | null | undefined,
): boolean {
  if (!title?.trim()) return false;
  return /\bpick\s*-?\s*up\b/i.test(title);
}

export type AddressBlockVisibilityOptions = {
  isPackingSlip?: boolean;
  isCreditNote?: boolean;
  isStorePickup?: boolean;
};

export function resolveDocumentDeliveryMethod(
  order: Pick<SalesOrderDocumentData, "isStorePickup" | "deliveryMethodName">,
  labels: Pick<
    TemplateEditorSettings["transactionLabels"],
    "deliveryMethodPickup" | "deliveryMethodShipping"
  >,
): string {
  const fromOrder = order.deliveryMethodName?.trim();
  if (fromOrder) return fromOrder;
  if (order.isStorePickup === true) {
    return labels.deliveryMethodPickup?.trim() || "Pick up in store";
  }
  return labels.deliveryMethodShipping?.trim() || "Shipping";
}

/** Whether a Bill To / Ship To / Customer Details column should render for this order. */
export function shouldShowDocumentAddressBlock(
  block: AddressBlockKey,
  settings: TemplateEditorSettings,
  order: SalesOrderDocumentData,
  options: AddressBlockVisibilityOptions = {},
): boolean {
  const { isPackingSlip, isCreditNote, isStorePickup } = options;

  if (block === "billing") {
    if (!settings.header.showBilling || isPackingSlip) return false;
    return partyBlockHasContent(settings.billingDetails, order.billing);
  }
  if (block === "shipping") {
    if (
      !settings.header.showShipping ||
      isPackingSlip ||
      isCreditNote ||
      isStorePickup
    ) {
      return false;
    }
    return partyBlockHasContent(settings.shippingDetails, order.shipping);
  }
  if (!settings.header.showCustomerDetails) return false;
  return partyBlockHasContent(settings.customerBlockDetails, order.customer);
}

export type ExpandedTableColumn = TemplateEditorSettings["columns"][number] & {
  customFieldId?: string;
};

/**
 * Enabled columns for document render. Each selected product metafield becomes
 * its own Custom column (side by side), not one joined header.
 */
export function expandEnabledTableColumns(
  columns: TemplateEditorSettings["columns"],
  selectedCustomFields?: ReadonlyArray<{
    id: string;
    name?: string | null;
    width?: number | null;
  }> | null,
): ExpandedTableColumn[] {
  const selected = (selectedCustomFields ?? []).filter(
    (field) => typeof field.id === "string" && field.id.trim(),
  );
  const result: ExpandedTableColumn[] = [];

  for (const column of columns) {
    if (!column.enabled) continue;
    // SKU / Barcode can render under the item title instead of as columns.
    if (
      (column.key === "sku" ||
        column.key === "ean" ||
        column.key === "barcode") &&
      column.showBelowItem === true
    ) {
      continue;
    }
    if (column.key !== "custom") {
      result.push(column);
      continue;
    }
    if (selected.length === 0) {
      result.push(column);
      continue;
    }
    for (const field of selected) {
      const name =
        typeof field.name === "string" ? field.name.trim() : "";
      const fieldWidth =
        typeof field.width === "number" && Number.isFinite(field.width)
          ? Math.max(1, field.width)
          : column.width;
      result.push({
        ...column,
        key: `custom:${field.id}`,
        label: name || column.label || "Custom",
        width: fieldWidth,
        customFieldId: field.id,
      });
    }
  }

  return result;
}

/** @deprecated Prefer expandEnabledTableColumns for multi-metafield headers. */
export function resolveTableColumnLabel(
  column: { key: string; label: string },
  selectedCustomFields?: ReadonlyArray<{ name?: string | null }> | null,
): string {
  if (!isCustomTableColumnKey(column.key) || column.key.startsWith("custom:")) {
    return column.label;
  }
  const names = (selectedCustomFields ?? [])
    .map((field) => (typeof field.name === "string" ? field.name.trim() : ""))
    .filter(Boolean);
  if (names.length === 0) return column.label;
  return names[0]!;
}

export function defaultColumnsForPreset(
  preset: SalesOrderTemplatePreset,
): TemplateEditorSettings["columns"] {
  const showImage = preset.showProductImages === true;
  const imageSize = preset.productImageSize ?? "medium";
  const isPackingSlip = preset.id.startsWith("packing-");
  return [
    { key: "number", enabled: true, width: 4, label: "#" },
    {
      key: "item",
      enabled: true,
      width: showImage ? (isPackingSlip ? 48 : 40) : isPackingSlip ? 46 : 36,
      label: "Item",
      showImage: showImage === true,
      ...(showImage ? { imageSize } : {}),
    },
    { key: "custom", enabled: false, width: 12, label: "Custom" },
    {
      key: "sku",
      enabled: true,
      width: 12,
      label: "SKU",
    },
    {
      key: "barcode",
      enabled: false,
      width: showImage ? (isPackingSlip ? 14 : 12) : 12,
      label: "Barcode",
    },
    {
      key: "quantity",
      enabled: true,
      width: showImage ? (isPackingSlip ? 12 : 8) : isPackingSlip ? 14 : 10,
      label: "Qty",
      showUnit: false,
    },
    {
      key: "rate",
      enabled: !isPackingSlip,
      width: showImage ? 9 : 10,
      label: "Rate",
      showComparePrice: true,
    },
    {
      key: "discount",
      enabled: false,
      width: showImage ? 9 : 10,
      label: "Discount",
    },
    { key: "discountPercentage", enabled: false, width: 10, label: "Discount %" },
    { key: "taxPercentage", enabled: false, width: 10, label: "Tax %" },
    { key: "taxAmount", enabled: false, width: 10, label: "Tax" },
    {
      key: "amount",
      enabled: !isPackingSlip,
      width: showImage ? 11 : 12,
      label: "Amount",
    },
  ];
}

/** SKU / Barcode lines shown under the product title when opted in. */
export function itemBelowTitleMetaLines(
  item: SalesOrderDocumentData["lineItems"][number],
  columns: TemplateEditorSettings["columns"],
): string[] {
  const lines: string[] = [];
  for (const key of ["sku", "barcode"] as const) {
    const column = columns.find((entry) => entry.key === key);
    if (!column?.enabled || column.showBelowItem !== true) continue;
    const value =
      key === "sku" ? item.sku?.trim() : item.barcode?.trim();
    if (!value) continue;
    const label = column.label?.trim() || (key === "sku" ? "SKU" : "Barcode");
    lines.push(`${label}: ${value}`);
  }
  return lines;
}

export function formatPercentOf(part: string, whole: string) {
  const amount = parseAmountNumber(part);
  const base = parseAmountNumber(whole);
  if (!Number.isFinite(amount) || !Number.isFinite(base) || base === 0) {
    return "0,00%";
  }
  return `${formatAmountDisplay((amount / base) * 100)}%`;
}

export function buildTaxSummaryFromLineItems(
  lineItems: SalesOrderDocumentData["lineItems"],
): SalesOrderDocumentData["taxSummary"] {
  const groups = new Map<
    string,
    { title: string; rate: string; taxable: number; tax: number }
  >();

  for (const item of lineItems) {
    const tax = Number(item.taxAmount);
    const taxable = Number(item.amount);
    if (!Number.isFinite(tax) || tax <= 0) continue;
    const rate =
      item.taxPercentage?.trim() ||
      formatPercentOf(String(tax), String(taxable > 0 ? taxable : tax));
    const key = rate;
    const current = groups.get(key) ?? {
      title: `Tax ${rate}`,
      rate,
      taxable: 0,
      tax: 0,
    };
    current.taxable += Number.isFinite(taxable) && taxable > 0 ? taxable : 0;
    current.tax += tax;
    groups.set(key, current);
  }

  return Array.from(groups.values()).map((row) => ({
    title: row.title,
    rate: row.rate,
    taxableAmount: row.taxable.toFixed(2),
    taxAmount: row.tax.toFixed(2),
  }));
}

export function resolveTaxSummaryLabel(label: string, moneySymbol: string) {
  return String(label || "")
    .replaceAll("{currency}", moneySymbol)
    .trim();
}

export function defaultTaxSummarySettings(): TemplateEditorSettings["taxSummary"] {
  return {
    enabled: false,
    title: "Tax Summary",
    detailsLabel: "Tax Details",
    showTaxableAmount: true,
    taxableAmountLabel: "Taxable Amount ({currency})",
    showTaxAmount: true,
    taxAmountLabel: "Tax Amount ({currency})",
    showTotalAmount: true,
    totalAmountLabel: "Total Amount ({currency})",
    totalLabel: "Total",
  };
}

export function mergeTaxSummarySettings(
  incoming: unknown,
  legacyShow?: boolean,
  /** Template-preset default (premium = true, Standard = false). */
  presetEnabled = false,
): TemplateEditorSettings["taxSummary"] {
  const defaults = defaultTaxSummarySettings();
  const input =
    incoming && typeof incoming === "object" && !Array.isArray(incoming)
      ? (incoming as Partial<TemplateEditorSettings["taxSummary"]>)
      : {};

  // Prefer explicit boolean; otherwise honor legacy flag; otherwise preset default.
  const enabled =
    typeof input.enabled === "boolean"
      ? input.enabled
      : typeof legacyShow === "boolean"
        ? legacyShow
        : presetEnabled;

  return {
    enabled,
    title:
      typeof input.title === "string" && input.title.trim()
        ? input.title
        : defaults.title,
    detailsLabel:
      typeof input.detailsLabel === "string" && input.detailsLabel.trim()
        ? input.detailsLabel
        : defaults.detailsLabel,
    showTaxableAmount: input.showTaxableAmount !== false,
    taxableAmountLabel:
      typeof input.taxableAmountLabel === "string" &&
      input.taxableAmountLabel.trim()
        ? input.taxableAmountLabel
        : defaults.taxableAmountLabel,
    showTaxAmount: input.showTaxAmount !== false,
    taxAmountLabel:
      typeof input.taxAmountLabel === "string" && input.taxAmountLabel.trim()
        ? input.taxAmountLabel
        : defaults.taxAmountLabel,
    showTotalAmount: input.showTotalAmount !== false,
    totalAmountLabel:
      typeof input.totalAmountLabel === "string" && input.totalAmountLabel.trim()
        ? input.totalAmountLabel
        : defaults.totalAmountLabel,
    totalLabel:
      typeof input.totalLabel === "string" && input.totalLabel.trim()
        ? input.totalLabel
        : defaults.totalLabel,
  };
}

export function formatTaxSummaryMoney(value: string | number) {
  const amount = parseAmountNumber(value);
  return Number.isFinite(amount) ? amount.toFixed(2) : "0.00";
}

/**
 * Parse stored/display amounts. Accepts US `50000.00` / `50,000.00`
 * and European `50.000,00` / `300,00`.
 */
export function parseAmountNumber(value: string | number | null | undefined) {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const raw = String(value ?? "")
    .replace(/\s+Nos$/i, "")
    .replace(/[^\d.,-]/g, "")
    .trim();
  if (!raw) return NaN;

  const hasComma = raw.includes(",");
  const hasDot = raw.includes(".");
  if (hasComma && hasDot) {
    // European thousands + decimal: 50.000,00
    if (raw.lastIndexOf(",") > raw.lastIndexOf(".")) {
      return Number(raw.replace(/\./g, "").replace(",", "."));
    }
    // US thousands + decimal: 50,000.00
    return Number(raw.replace(/,/g, ""));
  }
  if (hasComma && !hasDot) {
    // European decimal: 300,00
    return Number(raw.replace(",", "."));
  }
  return Number(raw);
}

/** European money/qty display: 50.000,00 · 300,00 · 1,00 */
export function formatAmountDisplay(value: string | number | null | undefined) {
  const amount = parseAmountNumber(value);
  if (!Number.isFinite(amount)) return "0,00";
  const negative = amount < 0;
  const fixed = Math.abs(amount).toFixed(2);
  const [intPart, decPart] = fixed.split(".");
  const withDots = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}${withDots},${decPart}`;
}

/** True when amount is present and not ±0.00 (hide zero totals rows). */
export function hasNonZeroAmount(value: string | number | null | undefined) {
  const amount = parseAmountNumber(value);
  return Number.isFinite(amount) && Math.abs(amount) >= 0.005;
}

export function normalizeFinancialStatus(value: string | null | undefined) {
  return (value || "").toUpperCase();
}

/** Hide Paid Amount on fully refunded/voided orders. */
export function shouldShowDocumentPaidAmount(
  order: Pick<SalesOrderDocumentData, "paidAmount" | "financialStatus">,
  enabled: boolean,
) {
  if (!enabled) return false;
  const status = normalizeFinancialStatus(order.financialStatus);
  if (status === "REFUNDED" || status === "VOIDED") return false;
  return hasNonZeroAmount(order.paidAmount);
}

/** Show Balance Due whenever enabled (including $0.00 when fully paid). */
export function shouldShowDocumentBalanceDue(
  _order: Pick<SalesOrderDocumentData, "balanceDue" | "financialStatus">,
  enabled: boolean,
) {
  return enabled === true;
}

export function shouldShowDocumentRefundedAmount(
  order: Pick<SalesOrderDocumentData, "refundedAmount" | "financialStatus">,
) {
  const status = normalizeFinancialStatus(order.financialStatus);
  if (status !== "REFUNDED" && status !== "PARTIALLY_REFUNDED") return false;
  return hasNonZeroAmount(order.refundedAmount);
}

/** Money cell with the same currency prefix used on Credit Total / PDF totals. */
export function formatDocumentMoney(
  value: string | number | null | undefined,
  currencyCode: string,
  display?: TemplateCurrencyDisplay | string | null,
) {
  return `${currencySymbol(currencyCode, display)}${formatAmountDisplay(value)}`;
}

export type CreditNoteRefundLineSource = {
  quantity: number;
  subtotal: string;
  tax: string;
  title: string;
  variantTitle: string;
  imageUrl: string;
  sku: string;
  barcode: string;
};

export type CreditNoteRefundSource = {
  refundLineItems: CreditNoteRefundLineSource[];
  /** Shipping amount refunded (positive). */
  shippingRefunded: number;
};

/** Shopify return line → return PDF line (qty/amount from the return, not the full order). */
export type ReturnDocumentLineSource = CreditNoteRefundLineSource;

export type ReturnDocumentSource = {
  returnLineItems: ReturnDocumentLineSource[];
};

function emptyCreditLine(
  title: string,
  amount: string,
): SalesOrderDocumentData["lineItems"][number] {
  return {
    title,
    variantTitle: "",
    imageUrl: "",
    quantity: "1",
    rate: amount,
    compareAtPrice: "",
    discount: "0.00",
    discountPercentage: "0.00%",
    taxPercentage: "0.00%",
    taxAmount: "0.00",
    amount,
    sku: "",
    barcode: "",
  };
}

/**
 * Rebuild credit-note lines/totals from Shopify refunds.
 * Credit Total = refunded amount (e.g. $50 partial), not the full invoice.
 * Amount-only refunds → one "Partial Refund / Adjustment – $50" line.
 */
export function adaptDocumentForCreditNote(
  order: SalesOrderDocumentData,
  source?: CreditNoteRefundSource | null,
  currencyDisplay?: TemplateCurrencyDisplay | string | null,
): SalesOrderDocumentData {
  const creditN =
    Math.round((parseAmountNumber(order.refundedAmount) || 0) * 100) / 100;

  // Cancel / no money refunded — keep invoice snapshot as the credit body.
  if (creditN <= 0) {
    return {
      ...order,
      paidAmount: "0.00",
      balanceDue: "0.00",
    };
  }

  const credit = creditN.toFixed(2);
  const moneyLabel = formatDocumentMoney(
    credit,
    order.currencyCode,
    currencyDisplay,
  );
  const productLines = source?.refundLineItems ?? [];
  const shippingN = Math.max(
    0,
    Math.round((source?.shippingRefunded || 0) * 100) / 100,
  );

  let lineItems: SalesOrderDocumentData["lineItems"];
  let subtotalN = 0;
  let taxN = 0;

  if (productLines.length === 0) {
    lineItems = [
      emptyCreditLine(
        `Partial Refund / Adjustment – ${moneyLabel}`,
        credit,
      ),
    ];
    subtotalN = creditN;
  } else {
    lineItems = productLines.map((item) => {
      const qty = Number(item.quantity) || 0;
      const sub =
        Math.round((parseAmountNumber(item.subtotal) || 0) * 100) / 100;
      const taxAmt =
        Math.round((parseAmountNumber(item.tax) || 0) * 100) / 100;
      const rate = qty > 0 ? sub / qty : sub;
      subtotalN += sub;
      taxN += taxAmt;
      const taxPct =
        sub > 0 && taxAmt > 0
          ? `${((taxAmt / sub) * 100).toFixed(2)}%`
          : "0.00%";
      return {
        title: item.title || "Refunded item",
        variantTitle: item.variantTitle || "",
        imageUrl: item.imageUrl || "",
        quantity: formatQuantityDisplay(qty || 1),
        rate: rate.toFixed(2),
        compareAtPrice: "",
        discount: "0.00",
        discountPercentage: "0.00%",
        taxPercentage: taxPct,
        taxAmount: taxAmt.toFixed(2),
        amount: sub.toFixed(2),
        sku: item.sku || "",
        barcode: item.barcode || "",
      };
    });

    const accounted =
      Math.round((subtotalN + taxN + shippingN) * 100) / 100;
    const remainder = Math.round((creditN - accounted) * 100) / 100;
    if (Math.abs(remainder) >= 0.01) {
      const rem = Math.abs(remainder).toFixed(2);
      lineItems.push(
        emptyCreditLine(
          `Partial Refund / Adjustment – ${formatDocumentMoney(
            rem,
            order.currencyCode,
            currencyDisplay,
          )}`,
          rem,
        ),
      );
      if (remainder > 0) subtotalN += remainder;
    }
  }

  const taxSummary =
    taxN > 0
      ? [
          {
            title: "Tax",
            rate: subtotalN > 0 ? `${((taxN / subtotalN) * 100).toFixed(2)}%` : "0.00%",
            taxableAmount: subtotalN.toFixed(2),
            taxAmount: taxN.toFixed(2),
          },
        ]
      : [];

  return {
    ...order,
    lineItems,
    subtotal: (productLines.length === 0 ? creditN : subtotalN).toFixed(2),
    discount: "0.00",
    shippingPrice: shippingN > 0 ? shippingN.toFixed(2) : "0.00",
    tax: taxN > 0 ? taxN.toFixed(2) : "0.00",
    total: credit,
    paidAmount: "0.00",
    balanceDue: "0.00",
    // Credit Total already shows the refund — hide duplicate Credit Amount row.
    refundedAmount: "0.00",
    taxSummary,
  };
}

/**
 * Rebuild return document lines from Shopify returnLineItems (returned qty only).
 * Keeps order.refundedAmount for the Refunded Amount row when money was refunded.
 */
export function adaptDocumentForReturn(
  order: SalesOrderDocumentData,
  source?: ReturnDocumentSource | null,
): SalesOrderDocumentData {
  const productLines = source?.returnLineItems ?? [];
  if (productLines.length === 0) {
    return {
      ...order,
      paidAmount: "0.00",
      balanceDue: "0.00",
    };
  }

  let subtotalN = 0;
  let taxN = 0;
  const lineItems = productLines.map((item) => {
    const qty = Number(item.quantity) || 0;
    const sub =
      Math.round((parseAmountNumber(item.subtotal) || 0) * 100) / 100;
    const taxAmt =
      Math.round((parseAmountNumber(item.tax) || 0) * 100) / 100;
    const rate = qty > 0 ? sub / qty : sub;
    subtotalN += sub;
    taxN += taxAmt;
    const taxPct =
      sub > 0 && taxAmt > 0
        ? `${((taxAmt / sub) * 100).toFixed(2)}%`
        : "0.00%";
    return {
      title: item.title || "Returned item",
      variantTitle: item.variantTitle || "",
      imageUrl: item.imageUrl || "",
      quantity: formatQuantityDisplay(qty || 1),
      rate: rate.toFixed(2),
      compareAtPrice: "",
      discount: "0.00",
      discountPercentage: "0.00%",
      taxPercentage: taxPct,
      taxAmount: taxAmt.toFixed(2),
      amount: sub.toFixed(2),
      sku: item.sku || "",
      barcode: item.barcode || "",
    };
  });

  const totalN = Math.round((subtotalN + taxN) * 100) / 100;
  const taxSummary =
    taxN > 0
      ? [
          {
            title: "Tax",
            rate:
              subtotalN > 0
                ? `${((taxN / subtotalN) * 100).toFixed(2)}%`
                : "0.00%",
            taxableAmount: subtotalN.toFixed(2),
            taxAmount: taxN.toFixed(2),
          },
        ]
      : [];

  return {
    ...order,
    lineItems,
    subtotal: subtotalN.toFixed(2),
    discount: "0.00",
    shippingPrice: "0.00",
    tax: taxN > 0 ? taxN.toFixed(2) : "0.00",
    total: totalN.toFixed(2),
    paidAmount: "0.00",
    balanceDue: "0.00",
    taxSummary,
  };
}

/**
 * Keep Paid / Balance / Refunded rows consistent with document Total.
 * Shopify outstanding/received can drift by cents from currentTotalPriceSet.
 */
export function reconcilePaymentAmounts(
  total: string,
  paid: string,
  outstanding: string,
  financialStatus?: string | null,
  refunded?: string,
): {
  paidAmount: string;
  balanceDue: string;
  refundedAmount: string;
} {
  const totalN = Math.round((parseAmountNumber(total) || 0) * 100) / 100;
  let paidN = Math.round((parseAmountNumber(paid) || 0) * 100) / 100;
  const outstandingN =
    Math.round((parseAmountNumber(outstanding) || 0) * 100) / 100;
  let refundedN = Math.round((parseAmountNumber(refunded) || 0) * 100) / 100;
  const status = normalizeFinancialStatus(financialStatus);

  if (status === "REFUNDED") {
    if (refundedN <= 0 && totalN > 0) refundedN = totalN;
    return {
      paidAmount: "0.00",
      // Refund is shown on Refunded Amount; nothing remains due.
      balanceDue: "0.00",
      refundedAmount: refundedN.toFixed(2),
    };
  }

  if (status === "VOIDED") {
    return {
      paidAmount: "0.00",
      balanceDue: "0.00",
      refundedAmount: "0.00",
    };
  }

  if (status === "PARTIALLY_REFUNDED" && refundedN > 0) {
    if (paidN > refundedN) {
      paidN = Math.round((paidN - refundedN) * 100) / 100;
    } else if (paidN <= 0 && totalN > 0) {
      paidN = Math.max(0, Math.round((totalN - refundedN) * 100) / 100);
    }
    let balanceN =
      outstandingN >= 0
        ? Math.round(outstandingN * 100) / 100
        : Math.round((totalN - paidN) * 100) / 100;
    if (balanceN < 0) balanceN = 0;
    return {
      paidAmount: paidN.toFixed(2),
      balanceDue: balanceN.toFixed(2),
      refundedAmount: refundedN.toFixed(2),
    };
  }

  if (
    (status === "PAID" || status === "PARTIALLY_REFUNDED") &&
    paidN <= 0 &&
    totalN > 0
  ) {
    paidN = totalN;
  }

  // Prefer deriving balance from Total − Paid so footer lines always add up.
  let balanceN = Math.round((totalN - paidN) * 100) / 100;
  if (balanceN < 0) {
    paidN = totalN;
    balanceN = 0;
  }

  // Fully unpaid: show Balance Due exactly equal to Total (not Shopify drift).
  if (paidN === 0 && totalN > 0) {
    balanceN = totalN;
  } else if (
    paidN > 0 &&
    Math.abs(paidN + outstandingN - totalN) <= 0.05 &&
    Math.abs(outstandingN - balanceN) > 0.005
  ) {
    // Tiny Shopify drift — keep paid, use derived balance so Total matches.
  }

  return {
    paidAmount: paidN.toFixed(2),
    balanceDue: balanceN.toFixed(2),
    refundedAmount: "0.00",
  };
}

/** Qty always as 2 European decimals, e.g. 10 → 10,00 */
export function formatQuantityDisplay(value: string | number | null | undefined) {
  return formatAmountDisplay(value);
}

export function computeTotalItemQuantity(
  lineItems: SalesOrderDocumentData["lineItems"],
) {
  const total = lineItems.reduce(
    (sum, item) => sum + (parseAmountNumber(item.quantity) || 0),
    0,
  );
  return formatQuantityDisplay(total);
}

/**
 * Reconstructing taxable = tax / rate causes ±0.01 rounding across rows.
 * Nudge the largest taxable row so Σ taxable + Σ tax equals the order total.
 */
export function reconcileTaxSummaryToOrderTotal(
  rows: SalesOrderDocumentData["taxSummary"],
  orderTotal: string,
  orderTax: string,
): SalesOrderDocumentData["taxSummary"] {
  if (rows.length === 0) return rows;
  const total = parseAmountNumber(orderTotal);
  const taxTotal = parseAmountNumber(orderTax);
  if (!Number.isFinite(total) || !Number.isFinite(taxTotal)) return rows;

  const targetTaxable = Math.round((total - taxTotal) * 100) / 100;
  const currentTaxable =
    Math.round(
      rows.reduce((sum, row) => sum + (parseAmountNumber(row.taxableAmount) || 0), 0) *
        100,
    ) / 100;
  const diff = Math.round((targetTaxable - currentTaxable) * 100) / 100;
  if (Math.abs(diff) < 0.005) return rows;

  let adjustIndex = 0;
  let largest = parseAmountNumber(rows[0]?.taxableAmount) || 0;
  for (let i = 1; i < rows.length; i += 1) {
    const value = parseAmountNumber(rows[i]?.taxableAmount) || 0;
    if (value > largest) {
      largest = value;
      adjustIndex = i;
    }
  }

  return rows.map((row, index) => {
    if (index !== adjustIndex) return row;
    const adjusted =
      Math.round(((parseAmountNumber(row.taxableAmount) || 0) + diff) * 100) / 100;
    return {
      ...row,
      taxableAmount: formatTaxSummaryMoney(Math.max(0, adjusted)),
    };
  });
}

/** Display rows for the Tax Summary table (details + total amount). */
export function taxSummaryDisplayRows(
  rows: SalesOrderDocumentData["taxSummary"],
) {
  return rows.map((row) => {
    const taxable = parseAmountNumber(row.taxableAmount) || 0;
    const tax = parseAmountNumber(row.taxAmount) || 0;
    const rate = row.rate?.trim() || "";
    const details =
      rate && !row.title.includes("(")
        ? `${row.title} (${rate})`
        : row.title;
    return {
      details,
      taxableAmount: formatAmountDisplay(taxable),
      taxAmount: formatAmountDisplay(tax),
      totalAmount: formatAmountDisplay(taxable + tax),
    };
  });
}

export function taxSummaryTotals(
  rows: SalesOrderDocumentData["taxSummary"],
  orderTotal?: string,
) {
  const taxable = rows.reduce(
    (sum, row) => sum + (parseAmountNumber(row.taxableAmount) || 0),
    0,
  );
  const tax = rows.reduce(
    (sum, row) => sum + (parseAmountNumber(row.taxAmount) || 0),
    0,
  );
  return {
    taxableAmount: formatAmountDisplay(taxable),
    taxAmount: formatAmountDisplay(tax),
    // Prefer document total so footer matches Paid Amount / Grand Total.
    totalAmount: orderTotal?.trim()
      ? formatAmountDisplay(orderTotal)
      : formatAmountDisplay(taxable + tax),
  };
}

export function formatTaxLineLabel(row: {
  title: string;
  rate: string;
}) {
  const title = row.title?.trim() || "Tax";
  const rate = row.rate?.trim();
  if (!rate) return title;
  const normalized = rate.endsWith("%") ? rate : `${rate}%`;
  return `${title} (${normalized})`;
}

export function currencySymbol(
  currencyCode: string,
  display:
    | TemplateCurrencyDisplay
    | string
    | null
    | undefined = DEFAULT_TEMPLATE_CURRENCY_DISPLAY,
) {
  const code = (currencyCode || "USD").trim().toUpperCase() || "USD";
  const mode = normalizeTemplateCurrencyDisplay(display);
  if (mode === "code") return `${code} `;

  // Prefer disambiguated symbols (A$, HK$, CA$), then narrow glyphs (฿, ₦, ₺).
  // Covers Shopify/ISO currencies via Intl; unknown codes fall back to letters.
  for (const currencyDisplay of ["symbol", "narrowSymbol"] as const) {
    try {
      const parts = new Intl.NumberFormat("en", {
        style: "currency",
        currency: code,
        currencyDisplay,
      }).formatToParts(1);
      const symbol = parts
        .find((part) => part.type === "currency")
        ?.value?.trim();
      if (symbol && symbol.toUpperCase() !== code) {
        return symbol;
      }
    } catch {
      // Non-ISO / unsupported currency for this display mode
    }
  }

  return `${code} `;
}

export function lineItemImageSizePx(
  size: "small" | "medium" | "large" | undefined,
) {
  if (size === "large") return 56;
  if (size === "medium") return 40;
  return 28;
}

export function lineItemImageSizeMm(
  size: "small" | "medium" | "large" | undefined,
) {
  if (size === "large") return 16;
  if (size === "medium") return 12;
  return 8;
}

/**
 * Template UI "margins (inches)" → CSS padding.
 * Uses 10mm per UI unit so Preview / Sales Order / PDF match the designed
 * spacing (UI 1.0 ≈ 10mm). Same formula everywhere.
 */
export function paperPaddingCss(margins: {
  top: number;
  right: number;
  bottom: number;
  left: number;
}) {
  const mm = (value: number) => `${Math.max(0, Number(value) || 0) * 10}mm`;
  return `${mm(margins.top)} ${mm(margins.right)} ${mm(margins.bottom)} ${mm(margins.left)}`;
}

/** Same mapping as paperPaddingCss, for vector PDF page margins. */
export function paperMarginMm(margins: {
  top: number;
  right: number;
  bottom: number;
  left: number;
}) {
  const toMm = (value: number) => Math.max(0, (Number(value) || 0) * 10);
  return {
    top: toMm(margins.top),
    right: toMm(margins.right),
    bottom: toMm(margins.bottom),
    left: toMm(margins.left),
  };
}

function parseLineQuantity(quantity: string) {
  const qty = parseAmountNumber(quantity);
  return Number.isFinite(qty) && qty > 0 ? qty : 0;
}

/**
 * When Show Compare Price is on and the line has a genuine commercial
 * discount, show the discounted unit price with the pre-discount unit
 * struck through. Quantity decreases, refunds, and tax differences are
 * not treated as discounts. Line amount stays authoritative.
 */
export function resolveDisplayedUnitPrice(
  item: {
    quantity: string;
    rate: string;
    discount: string;
    amount: string;
    compareAtPrice?: string;
    discountUnknown?: boolean;
  },
  showComparePrice: boolean,
): { rate: string; compareAtPrice: string } {
  if (item.discountUnknown) {
    return {
      rate: formatAmountDisplay(item.rate || 0),
      compareAtPrice: "",
    };
  }
  const storedUnit = parseAmountNumber(item.rate);
  const discount = parseAmountNumber(item.discount);
  const lineAmount = parseAmountNumber(item.amount);
  const qty = parseLineQuantity(item.quantity);
  const netUnit =
    qty > 0 && Number.isFinite(lineAmount) && lineAmount >= 0
      ? lineAmount / qty
      : storedUnit;
  const grossFromRate =
    qty > 0 && Number.isFinite(storedUnit) ? storedUnit * qty : Number.NaN;
  const amountMatchesGross =
    Number.isFinite(grossFromRate) &&
    Number.isFinite(lineAmount) &&
    Math.abs(grossFromRate - lineAmount) <= 0.009;
  const hasLineDiscount =
    Number.isFinite(discount) &&
    discount > 0.0001 &&
    !amountMatchesGross &&
    Number.isFinite(netUnit) &&
    Number.isFinite(storedUnit) &&
    storedUnit > netUnit + 0.0001;

  if (!showComparePrice || !hasLineDiscount) {
    return {
      rate: formatAmountDisplay(item.rate || 0),
      compareAtPrice: "",
    };
  }

  const displayRateNum = Number.isFinite(netUnit) ? netUnit : storedUnit;
  const originalUnit = Number.isFinite(storedUnit)
    ? storedUnit
    : Number.isFinite(displayRateNum)
      ? displayRateNum + discount / qty
      : displayRateNum;
  const compare =
    Number.isFinite(originalUnit) && originalUnit > displayRateNum + 0.0001
      ? formatAmountDisplay(originalUnit)
      : "";
  return {
    rate: formatAmountDisplay(displayRateNum),
    compareAtPrice: compare,
  };
}

export function mergeTotalsSettings(
  incoming: unknown,
  defaults: TemplateEditorSettings["totals"],
): TemplateEditorSettings["totals"] {
  const input =
    incoming && typeof incoming === "object" && !Array.isArray(incoming)
      ? (incoming as Partial<TemplateEditorSettings["totals"]> & {
          showDiscount?: boolean;
          discountLabel?: string;
          showTax?: boolean;
          taxLabel?: string;
        })
      : {};

  const merged = { ...defaults, ...input };

  const showDiscountAmount =
    typeof input.showDiscountAmount === "boolean"
      ? input.showDiscountAmount
      : typeof input.showDiscount === "boolean"
        ? input.showDiscount
        : defaults.showDiscountAmount;
  let discountAmountLabel =
    typeof input.discountAmountLabel === "string" &&
    input.discountAmountLabel.trim() !== ""
      ? input.discountAmountLabel
      : typeof input.discountLabel === "string" && input.discountLabel.trim() !== ""
        ? input.discountLabel
        : defaults.discountAmountLabel;

  const showVatAmount =
    typeof input.showVatAmount === "boolean"
      ? input.showVatAmount
      : typeof input.showTax === "boolean"
        ? input.showTax
        : defaults.showVatAmount;
  let vatAmountLabel =
    typeof input.vatAmountLabel === "string" && input.vatAmountLabel.trim() !== ""
      ? input.vatAmountLabel
      : typeof input.taxLabel === "string" && input.taxLabel.trim() !== ""
        ? input.taxLabel
        : defaults.vatAmountLabel;

  let shippingPriceLabel =
    merged.shippingPriceLabel || defaults.shippingPriceLabel;

  discountAmountLabel = normalizeStockTotalLabel(
    discountAmountLabel,
    "Discount Amount",
    "Discount",
  );
  shippingPriceLabel = normalizeStockTotalLabel(
    shippingPriceLabel,
    "Shipping Price",
    "Shipping Charge",
  );
  shippingPriceLabel = normalizeStockTotalLabel(
    shippingPriceLabel,
    "Shipping",
    "Shipping Charge",
  );
  vatAmountLabel = normalizeStockTotalLabel(
    normalizeStockTotalLabel(
      normalizeStockTotalLabel(vatAmountLabel, "VAT Amount", "Total Tax"),
      "VAT Tax",
      "Total Tax",
    ),
    "Tax",
    "Total Tax",
  );

  return {
    ...merged,
    showSubtotal: merged.showSubtotal !== false,
    subtotalLabel: merged.subtotalLabel || defaults.subtotalLabel,
    showQuantity: input.showQuantity === true,
    itemsInTotalLabel:
      typeof input.itemsInTotalLabel === "string" &&
      input.itemsInTotalLabel.trim() !== ""
        ? input.itemsInTotalLabel
        : defaults.itemsInTotalLabel,
    showTaxLines:
      typeof input.showTaxLines === "boolean"
        ? input.showTaxLines
        : defaults.showTaxLines,
    showDiscountAmount,
    discountAmountLabel,
    showShippingPrice: merged.showShippingPrice !== false,
    shippingPriceLabel,
    showVatAmount,
    vatAmountLabel,
    showPaidAmount:
      typeof input.showPaidAmount === "boolean"
        ? input.showPaidAmount
        : defaults.showPaidAmount,
    paidAmountLabel: merged.paidAmountLabel || defaults.paidAmountLabel,
    showBalanceDue:
      typeof input.showBalanceDue === "boolean"
        ? input.showBalanceDue
        : defaults.showBalanceDue,
    balanceDueLabel: merged.balanceDueLabel || defaults.balanceDueLabel,
    refundedAmountLabel:
      merged.refundedAmountLabel || defaults.refundedAmountLabel,
    paymentStatusStyle: normalizePaymentStatusStyle(
      input.paymentStatusStyle,
      defaults.paymentStatusStyle ?? "inTotals",
    ),
    totalLabel: merged.totalLabel || defaults.totalLabel,
  };
}

function normalizeStockTotalLabel(
  value: string,
  legacy: string,
  next: string,
) {
  return value.trim() === legacy ? next : value;
}

export function hasLegacyTotalLabels(totals: {
  discountAmountLabel?: string;
  shippingPriceLabel?: string;
  vatAmountLabel?: string;
}) {
  const discount = totals.discountAmountLabel?.trim();
  const shipping = totals.shippingPriceLabel?.trim();
  const vat = totals.vatAmountLabel?.trim();
  return (
    discount === "Discount Amount" ||
    shipping === "Shipping Price" ||
    shipping === "Shipping" ||
    vat === "VAT Amount" ||
    vat === "VAT Tax" ||
    vat === "Tax"
  );
}

export function formatSalesOrderDocumentNumber(
  numbering: TemplateEditorSettings["numbering"],
  offset = 0,
) {
  const padLength = Math.max(numbering.startingNumber.length, 1);
  const base = Number.parseInt(numbering.startingNumber, 10);
  const next = (Number.isFinite(base) ? base : 1) + offset;
  return `${numbering.prefix}${String(Math.max(0, next)).padStart(padLength, "0")}${numbering.suffix ?? ""}`;
}

export function resolveSalesOrderTemplateId(value: string | null | undefined) {
  if (value && findTemplatePreset(value)) return value;
  return DEFAULT_SALES_ORDER_TEMPLATE_ID;
}

export function salesOrderTemplateName(templateId: string) {
  return findTemplatePreset(templateId)?.name ?? "Standard";
}

export function resolveDocumentTypeForTemplateId(
  templateId: string,
):
  | "sales-order"
  | "invoice"
  | "draft"
  | "return"
  | "credit-note"
  | "packing-slip"
  | null {
  if (templateId.startsWith("sales-")) return "sales-order";
  if (templateId.startsWith("invoice-")) return "invoice";
  if (templateId.startsWith("draft-")) return "draft";
  if (templateId.startsWith("return-")) return "return";
  if (templateId.startsWith("credit-")) return "credit-note";
  if (templateId.startsWith("packing-")) return "packing-slip";
  return null;
}

export function toOrderGid(orderIdParam: string) {
  if (orderIdParam.startsWith("gid://")) return orderIdParam;
  return `gid://shopify/Order/${orderIdParam}`;
}

export function formatOrderDate(
  value: string,
  dateFormat: TemplateDateFormat | string | null | undefined = DEFAULT_TEMPLATE_DATE_FORMAT,
) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const format = normalizeTemplateDateFormat(dateFormat);
  // Use UTC so ISO order timestamps don't shift the calendar day by timezone.
  const year = date.getUTCFullYear();
  const monthIndex = date.getUTCMonth();
  const day = date.getUTCDate();
  const dd = String(day).padStart(2, "0");
  const mm = String(monthIndex + 1).padStart(2, "0");
  const yyyy = String(year);
  const monthName = new Intl.DateTimeFormat("en-US", {
    month: "long",
    timeZone: "UTC",
  }).format(date);

  switch (format) {
    case "YYYY/MM/DD":
      return `${yyyy}/${mm}/${dd}`;
    case "YYYY-MM-DD":
      return `${yyyy}-${mm}-${dd}`;
    case "YYYY.MM.DD":
      return `${yyyy}.${mm}.${dd}`;
    case "DD/MM/YYYY":
      return `${dd}/${mm}/${yyyy}`;
    case "DD.MM.YYYY":
      return `${dd}.${mm}.${yyyy}`;
    case "YYYY MMMM DD":
      return `${yyyy} ${monthName} ${dd}`;
    case "MMMM DD, YYYY":
      return `${monthName} ${dd}, ${yyyy}`;
    case "DD MMMM, YYYY":
      return `${dd} ${monthName}, ${yyyy}`;
    case "DD MMMM YYYY":
      return `${dd} ${monthName} ${yyyy}`;
    case "DD-MM-YYYY":
    default:
      return `${dd}-${mm}-${yyyy}`;
  }
}

export function defaultTemplateSettings(
  name: string,
  templateId: string = DEFAULT_SALES_ORDER_TEMPLATE_ID,
): TemplateEditorSettings {
  const preset = getSalesOrderTemplatePreset(templateId);
  const isPremium = isPremiumTemplatePreset(templateId);
  const isInvoice = templateId.startsWith("invoice-");
  const isDraft = templateId.startsWith("draft-");
  const isReturn = templateId.startsWith("return-");
  const isCreditNote = templateId.startsWith("credit-");
  const isPackingSlip = templateId.startsWith("packing-");
  const isSalesOrderDoc =
    !isInvoice && !isDraft && !isReturn && !isCreditNote && !isPackingSlip;
  const isNonPaymentDoc = isDraft || isReturn || isCreditNote || isPackingSlip;
  const showDeliveryMethodDefault =
    isSalesOrderDoc || isInvoice || isDraft || isPackingSlip;
  return {
    name,
    language: "en",
    dateFormat: DEFAULT_TEMPLATE_DATE_FORMAT,
    currencyDisplay: DEFAULT_TEMPLATE_CURRENCY_DISPLAY,
    paperSize: "A4",
    orientation: "portrait",
    designVersion: isPremium ? PREMIUM_DESIGN_VERSION : 1,
    margins: {
      top: 1,
      bottom: 1,
      left: 1,
      right: 1,
    },
    taxSummary: {
      ...defaultTaxSummarySettings(),
      enabled: preset.showTaxSummary === true && !isPackingSlip && !isReturn,
    },
    fontFamily: preset.fontFamily,
    backgroundColor: preset.backgroundColor,
    appearance: {
      ...defaultTemplateAppearance,
      ...preset.appearance,
    },
    logoSize: preset.logoSize ?? 46,
    logoPosition: preset.logoPosition,
    metaStyle: preset.metaStyle,
    header: {
      showLogo: true,
      showOrganization: true,
      showCustomer: true,
      showBilling: !isPackingSlip,
      showShipping: !isCreditNote,
      showCustomerDetails: true,
      showDocumentTitle: true,
      showOrderNumber: true,
      showDate: true,
      // Sales Order# is already the title line — skip redundant Ref# / Shopify rows.
      showReference: !isSalesOrderDoc,
      showShopifyOrder: false,
      showExpectedShipmentDate: isPackingSlip,
      showPaymentMethod: !isNonPaymentDoc,
      showDeliveryMethod: showDeliveryMethodDefault,
    },
    billingDetails: [
      { key: "company", enabled: true, label: "Company" },
      { key: "name", enabled: true, label: "Name" },
      { key: "address", enabled: true, label: "Address" },
      { key: "phone", enabled: true, label: "Phone" },
      { key: "email", enabled: true, label: "Email" },
    ],
    shippingDetails: [
      { key: "company", enabled: true, label: "Company" },
      { key: "name", enabled: true, label: "Name" },
      { key: "address", enabled: true, label: "Address" },
      { key: "phone", enabled: true, label: "Phone" },
      { key: "email", enabled: true, label: "Email" },
    ],
    addressBlockOrder: isPackingSlip
      ? (["shipping", "customer", "billing"] as AddressBlockKey[])
      : isCreditNote
        ? (["billing", "customer", "shipping"] as AddressBlockKey[])
        : [...DEFAULT_ADDRESS_BLOCK_ORDER],
    transactionLabels: {
      organization: "Organization",
      customer: "Bill To",
      shipping: "Ship To",
      customerDetails: "Customer Details",
      documentTitle: isPackingSlip
        ? "PACKING SLIP"
        : isCreditNote
          ? "CREDIT NOTE"
          : isReturn
            ? "RETURN"
            : isDraft
              ? "DRAFT"
              : isInvoice
                ? "INVOICE"
                : "SALES ORDER",
      orderNumber: isPackingSlip
        ? "Packing Slip#"
        : isCreditNote
          ? "Credit Note#"
          : isReturn
            ? "Return#"
            : isDraft
              ? "Draft#"
              : isInvoice
                ? "Invoice#"
                : "Sales Order#",
      date: isPackingSlip
        ? "Packing Date"
        : isCreditNote
          ? "Credit Note Date"
          : isReturn
            ? "Return Date"
            : isDraft
              ? "Draft Date"
              : isInvoice
                ? "Invoice Date"
                : "Order Date",
      reference: isPackingSlip || isReturn
        ? "Order Ref#"
        : "Ref#",
      shopifyOrder: "Shopify Order#",
      expectedShipmentDate: "Expected Shipment Date",
      paymentMethod: "Payment Method",
      deliveryMethod: "Delivery Method",
      deliveryMethodPickup: "Pick up in store",
      deliveryMethodShipping: "Shipping",
    },
    numbering: {
      prefix: isPackingSlip
        ? "PS-"
        : isCreditNote
          ? "CN-"
          : isReturn
            ? "RET-"
            : isDraft
              ? "DFT-"
              : isInvoice
                ? "INV-"
                : "SO-",
      startingNumber: "0001",
      suffix: "",
    },
    customerBlockDetails: [
      { key: "company", enabled: true, label: "Company" },
      { key: "name", enabled: true, label: "Name" },
      { key: "address", enabled: true, label: "Address" },
      { key: "phone", enabled: true, label: "Phone" },
      { key: "email", enabled: true, label: "Email" },
    ],
    columns: defaultColumnsForPreset(preset),
    selectedCustomFields: [],
    totals: {
      showSubtotal: !isPackingSlip,
      subtotalLabel: "Sub Total",
      showQuantity: isPackingSlip || isReturn,
      itemsInTotalLabel: isPackingSlip
        ? "Items packed"
        : isReturn
          ? "Items returned"
          : "Items in Total",
      // Invoice / credit note / packing: tax line details off by default.
      showTaxLines:
        isPremium &&
        !isInvoice &&
        !isDraft &&
        !isReturn &&
        !isCreditNote &&
        !isPackingSlip,
      showDiscountAmount: !isPackingSlip && !isReturn,
      discountAmountLabel: "Discount",
      showShippingPrice: !isCreditNote && !isPackingSlip && !isReturn,
      shippingPriceLabel: "Shipping Charge",
      showVatAmount: !isPackingSlip && !isReturn,
      vatAmountLabel: "Total Tax",
      showPaidAmount: isNonPaymentDoc ? false : isInvoice ? true : preset.showPaidAmount === true,
      paidAmountLabel: "Paid Amount",
      showBalanceDue: isNonPaymentDoc
        ? false
        : isInvoice || templateId === "sales-standard"
          ? true
          : preset.showBalanceDue === true,
      balanceDueLabel: "Balance Due",
      refundedAmountLabel: isCreditNote ? "Credit Amount" : "Refunded Amount",
      paymentStatusStyle: preset.paymentStatusStyle,
      totalLabel: isPackingSlip
        ? "Packed Total"
        : isCreditNote
          ? "Credit Total"
          : "Total",
    },
    notesLabel: "Notes",
    notes: isPackingSlip
      ? "Please check contents against this packing slip."
      : isCreditNote
        ? "Credit issued against the referenced invoice."
        : "Thanks for your business.",
    preferShopifyOrderNote: false,
    termsLabel: "Terms & Conditions",
    terms: isPackingSlip
      ? "Report missing or damaged items within 48 hours of delivery."
      : isCreditNote
        ? "This credit note may be applied to future purchases or refunded as agreed."
        : "Payment is due on receipt.",
    showSignature: false,
    showStamp: false,
  };
}

export function mergeTemplateSettings(
  value: unknown,
  defaultName: string,
  templateId: string = DEFAULT_SALES_ORDER_TEMPLATE_ID,
): TemplateEditorSettings {
  const defaults = defaultTemplateSettings(defaultName, templateId);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...defaults, shopifyOrderDefaultReset: true };
  }
  const input = value as Partial<TemplateEditorSettings>;
  const isPremiumSales = isPremiumTemplatePreset(templateId);
  const needsLookUpgrade =
    isPremiumSales &&
    Number(input.designVersion ?? 0) < PREMIUM_DESIGN_VERSION;
  const taxSummary = mergeTaxSummarySettings(
    input.taxSummary,
    input.showTaxSummaryTable === true,
    defaults.taxSummary.enabled,
  );
  const totals = mergeTotalsSettings(input.totals, defaults.totals);
  return {
    ...defaults,
    ...input,
    language: normalizeTemplateLanguage(input.language, "en"),
    dateFormat: normalizeTemplateDateFormat(
      input.dateFormat,
      defaults.dateFormat ?? DEFAULT_TEMPLATE_DATE_FORMAT,
    ),
    currencyDisplay: normalizeTemplateCurrencyDisplay(
      input.currencyDisplay,
      defaults.currencyDisplay ?? DEFAULT_TEMPLATE_CURRENCY_DISPLAY,
    ),
    designVersion: isPremiumSales
      ? PREMIUM_DESIGN_VERSION
      : Number(input.designVersion ?? 1) || 1,
    // Persist on next Save so later loads can honor an explicit merchant choice.
    shopifyOrderDefaultReset: true,
    taxSummary: isPremiumSales
      ? defaults.taxSummary.enabled
        ? {
            ...taxSummary,
            enabled: true,
            showTaxableAmount: true,
            showTaxAmount: true,
            showTotalAmount: true,
          }
        : {
            ...taxSummary,
            enabled: false,
          }
      : taxSummary,
    showTaxSummaryTable: undefined,
    preferShopifyOrderNote: input.preferShopifyOrderNote === true,
    showSignature: input.showSignature === true,
    showStamp: input.showStamp === true,
    logoPosition: needsLookUpgrade
      ? defaults.logoPosition
      : salesOrderLogoPosition(templateId, input),
    metaStyle: needsLookUpgrade
      ? defaults.metaStyle
      : salesOrderMetaStyle(templateId, input),
    paperSize: needsLookUpgrade
      ? defaults.paperSize
      : input.paperSize === "A5" ||
          input.paperSize === "A4" ||
          input.paperSize === "Letter"
        ? input.paperSize
        : defaults.paperSize,
    orientation: needsLookUpgrade
      ? defaults.orientation
      : input.orientation === "landscape" || input.orientation === "portrait"
        ? input.orientation
        : defaults.orientation,
    margins: needsLookUpgrade
      ? { ...defaults.margins }
      : { ...defaults.margins, ...input.margins },
    terms:
      typeof input.terms === "string" && input.terms.trim() !== ""
        ? input.terms
        : defaults.terms,
    fontFamily: needsLookUpgrade
      ? defaults.fontFamily
      : typeof input.fontFamily === "string" && input.fontFamily.trim()
        ? input.fontFamily
        : defaults.fontFamily,
    backgroundColor: needsLookUpgrade
      ? defaults.backgroundColor
      : typeof input.backgroundColor === "string" && input.backgroundColor.trim()
        ? input.backgroundColor
        : defaults.backgroundColor,
    appearance: (() => {
      // On look upgrade, use this template's preset colors only (ignore stale saves).
      const incoming =
        !needsLookUpgrade &&
        input.appearance &&
        typeof input.appearance === "object" &&
        !Array.isArray(input.appearance)
          ? (input.appearance as Partial<TemplateAppearance>)
          : {};
      return {
        ...defaults.appearance,
        ...incoming,
        bodyFontSize: clampAppearanceFontSize(
          incoming.bodyFontSize,
          defaults.appearance.bodyFontSize,
          8,
          18,
        ),
        titleFontSize: clampAppearanceFontSize(
          incoming.titleFontSize,
          defaults.appearance.titleFontSize,
          14,
          48,
        ),
        organizationFontSize: clampAppearanceFontSize(
          incoming.organizationFontSize,
          defaults.appearance.organizationFontSize,
          8,
          24,
        ),
        organizationDetailsFontSize: clampAppearanceFontSize(
          incoming.organizationDetailsFontSize,
          defaults.appearance.organizationDetailsFontSize,
          7,
          18,
        ),
        companyFontSize: clampAppearanceFontSize(
          incoming.companyFontSize,
          defaults.appearance.companyFontSize,
          8,
          24,
        ),
        customerNameFontSize: clampAppearanceFontSize(
          incoming.customerNameFontSize,
          defaults.appearance.customerNameFontSize,
          8,
          24,
        ),
        customerDetailsFontSize: clampAppearanceFontSize(
          incoming.customerDetailsFontSize,
          defaults.appearance.customerDetailsFontSize,
          7,
          18,
        ),
        addressLabelFontSize: clampAppearanceFontSize(
          incoming.addressLabelFontSize,
          defaults.appearance.addressLabelFontSize,
          7,
          18,
        ),
        orderNumberFontSize: clampAppearanceFontSize(
          incoming.orderNumberFontSize,
          defaults.appearance.orderNumberFontSize,
          8,
          24,
        ),
        metadataFontSize: clampAppearanceFontSize(
          incoming.metadataFontSize,
          defaults.appearance.metadataFontSize,
          7,
          18,
        ),
        tableHeaderFontSize: clampAppearanceFontSize(
          incoming.tableHeaderFontSize,
          defaults.appearance.tableHeaderFontSize,
          7,
          18,
        ),
        tableBodyFontSize: clampAppearanceFontSize(
          incoming.tableBodyFontSize,
          defaults.appearance.tableBodyFontSize,
          7,
          18,
        ),
        totalsFontSize: clampAppearanceFontSize(
          incoming.totalsFontSize,
          defaults.appearance.totalsFontSize,
          8,
          20,
        ),
        paymentStatusLabelFontSize: clampAppearanceFontSize(
          incoming.paymentStatusLabelFontSize,
          defaults.appearance.paymentStatusLabelFontSize,
          7,
          18,
        ),
        paymentStatusValueFontSize: clampAppearanceFontSize(
          incoming.paymentStatusValueFontSize,
          defaults.appearance.paymentStatusValueFontSize,
          7,
          18,
        ),
        taxSummaryTitleFontSize: clampAppearanceFontSize(
          incoming.taxSummaryTitleFontSize,
          defaults.appearance.taxSummaryTitleFontSize,
          7,
          18,
        ),
        taxSummaryHeaderFontSize: clampAppearanceFontSize(
          incoming.taxSummaryHeaderFontSize,
          defaults.appearance.taxSummaryHeaderFontSize,
          7,
          18,
        ),
        taxSummaryBodyFontSize: clampAppearanceFontSize(
          incoming.taxSummaryBodyFontSize,
          defaults.appearance.taxSummaryBodyFontSize,
          7,
          18,
        ),
        notesLabelFontSize: clampAppearanceFontSize(
          incoming.notesLabelFontSize ??
            (incoming as { notesFontSize?: number }).notesFontSize,
          defaults.appearance.notesLabelFontSize,
          7,
          18,
        ),
        notesBodyFontSize: clampAppearanceFontSize(
          incoming.notesBodyFontSize ??
            (incoming as { notesFontSize?: number }).notesFontSize,
          defaults.appearance.notesBodyFontSize,
          7,
          18,
        ),
        termsLabelFontSize: clampAppearanceFontSize(
          incoming.termsLabelFontSize ??
            (incoming as { termsFontSize?: number }).termsFontSize,
          defaults.appearance.termsLabelFontSize,
          7,
          18,
        ),
        termsBodyFontSize: clampAppearanceFontSize(
          incoming.termsBodyFontSize ??
            (incoming as { termsFontSize?: number }).termsFontSize,
          defaults.appearance.termsBodyFontSize,
          7,
          18,
        ),
        notesLabelColor:
          incoming.notesLabelColor ??
          (incoming as { notesColor?: string }).notesColor ??
          defaults.appearance.notesLabelColor,
        notesBodyColor:
          incoming.notesBodyColor ??
          (incoming as { notesColor?: string }).notesColor ??
          defaults.appearance.notesBodyColor,
        termsLabelColor:
          incoming.termsLabelColor ??
          (incoming as { termsColor?: string }).termsColor ??
          defaults.appearance.termsLabelColor,
        termsBodyColor:
          incoming.termsBodyColor ??
          (incoming as { termsColor?: string }).termsColor ??
          defaults.appearance.termsBodyColor,
        paymentStatusLabelColor:
          incoming.paymentStatusLabelColor ??
          defaults.appearance.paymentStatusLabelColor,
        paymentStatusValueColor:
          incoming.paymentStatusValueColor ??
          defaults.appearance.paymentStatusValueColor,
        paymentStatusBorderColor:
          incoming.paymentStatusBorderColor ??
          defaults.appearance.paymentStatusBorderColor,
        taxSummaryTitleColor:
          incoming.taxSummaryTitleColor ??
          defaults.appearance.taxSummaryTitleColor,
        taxSummaryHeaderBackground:
          incoming.taxSummaryHeaderBackground ??
          defaults.appearance.taxSummaryHeaderBackground,
        taxSummaryHeaderText:
          incoming.taxSummaryHeaderText ??
          defaults.appearance.taxSummaryHeaderText,
        taxSummaryTextColor:
          incoming.taxSummaryTextColor ??
          defaults.appearance.taxSummaryTextColor,
        taxSummaryBorderColor:
          incoming.taxSummaryBorderColor ??
          defaults.appearance.taxSummaryBorderColor,
      };
    })(),
    header: (() => {
      const incoming =
        input.header &&
        typeof input.header === "object" &&
        !Array.isArray(input.header)
          ? (input.header as Partial<TemplateEditorSettings["header"]>)
          : {};
      const merged = { ...defaults.header, ...incoming };
      const legacyShow = merged.showCustomer !== false;
      const showBilling =
        typeof incoming.showBilling === "boolean"
          ? incoming.showBilling
          : legacyShow;
      const showShipping =
        typeof incoming.showShipping === "boolean"
          ? incoming.showShipping
          : legacyShow;
      const showCustomerDetails =
        typeof incoming.showCustomerDetails === "boolean"
          ? incoming.showCustomerDetails
          : legacyShow;
      return {
        ...merged,
        showBilling,
        showShipping,
        showCustomerDetails,
        showCustomer: showBilling || showShipping || showCustomerDetails,
        showReference: merged.showReference !== false,
        // Off by default. Older saves may still have true from the previous
        // product default — only honor that after shopifyOrderDefaultReset.
        showShopifyOrder:
          input.shopifyOrderDefaultReset === true &&
          incoming.showShopifyOrder === true,
        showExpectedShipmentDate: merged.showExpectedShipmentDate === true,
        showPaymentMethod: merged.showPaymentMethod !== false,
        showDeliveryMethod: merged.showDeliveryMethod !== false,
      };
    })(),
    billingDetails: (() => {
      const allowed = new Set(
        defaults.billingDetails.map((field) => field.key),
      );
      const source = Array.isArray(input.billingDetails)
        ? input.billingDetails
        : defaults.billingDetails;
      const seen = new Set<string>();
      const normalized: Array<{
        key: string;
        enabled: boolean;
        label: string;
      }> = [];
      for (const field of source) {
        if (
          !field ||
          typeof field.key !== "string" ||
          !allowed.has(field.key) ||
          seen.has(field.key)
        ) {
          continue;
        }
        seen.add(field.key);
        normalized.push({
          key: field.key,
          enabled: field.enabled !== false,
          label:
            typeof field.label === "string" && field.label.trim()
              ? field.label
              : field.key,
        });
      }
      for (const field of defaults.billingDetails) {
        if (!seen.has(field.key)) normalized.push({ ...field });
      }
      return normalized;
    })(),
    shippingDetails: Array.isArray(input.shippingDetails)
      ? input.shippingDetails
      : defaults.shippingDetails,
    customerBlockDetails: (() => {
      const allowedStandard = new Set(
        defaults.customerBlockDetails.map((field) => field.key),
      );
      const source = Array.isArray(input.customerBlockDetails)
        ? input.customerBlockDetails
        : defaults.customerBlockDetails;
      const seen = new Set<string>();
      const normalized: Array<{
        key: string;
        enabled: boolean;
        label: string;
      }> = [];
      for (const field of source) {
        if (
          !field ||
          typeof field.key !== "string" ||
          seen.has(field.key) ||
          (!allowedStandard.has(field.key) &&
            !isCustomerMetafieldDetailKey(field.key))
        ) {
          continue;
        }
        seen.add(field.key);
        normalized.push({
          key: field.key,
          enabled: field.enabled !== false,
          label:
            typeof field.label === "string" && field.label.trim()
              ? field.label
              : field.key,
        });
      }
      for (const field of defaults.customerBlockDetails) {
        if (!seen.has(field.key)) normalized.push({ ...field });
      }
      return normalized;
    })(),
    addressBlockOrder: normalizeAddressBlockOrder(
      (input as { addressBlockOrder?: unknown }).addressBlockOrder,
      defaults.addressBlockOrder,
    ),
    transactionLabels: {
      organization:
        input.transactionLabels?.organization ??
        defaults.transactionLabels.organization,
      customer:
        input.transactionLabels?.customer ?? defaults.transactionLabels.customer,
      shipping:
        input.transactionLabels?.shipping ?? defaults.transactionLabels.shipping,
      customerDetails:
        input.transactionLabels?.customerDetails ??
        defaults.transactionLabels.customerDetails,
      documentTitle:
        input.transactionLabels?.documentTitle ??
        defaults.transactionLabels.documentTitle,
      orderNumber:
        input.transactionLabels?.orderNumber ??
        defaults.transactionLabels.orderNumber,
      date: input.transactionLabels?.date ?? defaults.transactionLabels.date,
      reference:
        input.transactionLabels?.reference ??
        defaults.transactionLabels.reference,
      shopifyOrder:
        input.transactionLabels?.shopifyOrder ??
        defaults.transactionLabels.shopifyOrder,
      expectedShipmentDate:
        input.transactionLabels?.expectedShipmentDate ??
        defaults.transactionLabels.expectedShipmentDate,
      paymentMethod:
        input.transactionLabels?.paymentMethod ??
        defaults.transactionLabels.paymentMethod,
      deliveryMethod:
        input.transactionLabels?.deliveryMethod ??
        defaults.transactionLabels.deliveryMethod,
      deliveryMethodPickup:
        input.transactionLabels?.deliveryMethodPickup ??
        defaults.transactionLabels.deliveryMethodPickup,
      deliveryMethodShipping:
        input.transactionLabels?.deliveryMethodShipping ??
        defaults.transactionLabels.deliveryMethodShipping,
    },
    numbering: (() => {
      const incoming =
        input.numbering &&
        typeof input.numbering === "object" &&
        !Array.isArray(input.numbering)
          ? (input.numbering as Partial<TemplateEditorSettings["numbering"]>)
          : {};
      const rawStarting =
        typeof incoming.startingNumber === "string" ||
        typeof incoming.startingNumber === "number"
          ? String(incoming.startingNumber)
          : defaults.numbering.startingNumber;
      const digitsOnly = rawStarting.replace(/\D/g, "");
      return {
        prefix:
          typeof incoming.prefix === "string"
            ? incoming.prefix
            : defaults.numbering.prefix,
        startingNumber:
          digitsOnly.length > 0
            ? digitsOnly
            : defaults.numbering.startingNumber,
        suffix:
          typeof incoming.suffix === "string"
            ? incoming.suffix
            : defaults.numbering.suffix,
      };
    })(),
    columns: Array.isArray(input.columns)
      ? (() => {
          const mapped = input.columns.map((column) => {
            if (!column || typeof column !== "object" || !("key" in column)) {
              return column;
            }
            let next = column as TemplateEditorSettings["columns"][number];
            if (next.key === "ean") {
              next = {
                ...next,
                key: "barcode",
                enabled: false,
                label:
                  typeof next.label === "string" &&
                  next.label !== "EAN" &&
                  next.label.trim() &&
                  next.label.trim() !== "SKU"
                    ? next.label
                    : "Barcode",
              };
            }
            if (next.key === "barcode") {
              next = {
                ...next,
                enabled: next.enabled === true,
                showBelowItem: next.showBelowItem === true,
                label:
                  typeof next.label === "string" && next.label.trim()
                    ? next.label
                    : "Barcode",
              };
            }
            if (next.key === "sku") {
              next = {
                ...next,
                showBelowItem: next.showBelowItem === true,
                // Legacy defaults (10 / 11 / 14 / 16) → current default 12.
                width:
                  next.width === 10 ||
                  next.width === 11 ||
                  next.width === 14 ||
                  next.width === 16
                    ? 12
                    : next.width,
              };
            }
            if (next.key === "rate") {
              next = {
                ...next,
                showComparePrice: next.showComparePrice !== false,
                label:
                  !next.label?.trim() || next.label.trim() === "Unit Price"
                    ? "Rate"
                    : next.label,
              };
            }
            if (next.key === "item") {
              const imageSize =
                next.imageSize === "small" ||
                next.imageSize === "medium" ||
                next.imageSize === "large"
                  ? next.imageSize
                  : "medium";
              const preset = getSalesOrderTemplatePreset(templateId);
              const allowImages = preset.admin.productImages === true;
              next = {
                ...next,
                showImage: allowImages && next.showImage === true,
                imageSize,
              };
            }
            return next;
          });
          const savedKeys = new Set(
            mapped
              .filter(
                (column): column is TemplateEditorSettings["columns"][number] =>
                  Boolean(
                    column &&
                      typeof column === "object" &&
                      "key" in column &&
                      typeof column.key === "string",
                  ),
              )
              .map((column) => column.key),
          );
          const merged = [...mapped];
          for (const column of defaults.columns) {
            if (!savedKeys.has(column.key)) {
              const insertAfter = defaults.columns
                .slice(
                  0,
                  defaults.columns.findIndex((item) => item.key === column.key),
                )
                .map((item) => item.key)
                .reverse()
                .find((key) => savedKeys.has(key));
              const insertIndex = insertAfter
                ? merged.findIndex(
                    (item) =>
                      item &&
                      typeof item === "object" &&
                      "key" in item &&
                      item.key === insertAfter,
                  ) + 1
                : 0;
              merged.splice(insertIndex, 0, column);
              savedKeys.add(column.key);
            }
          }
          const skuIndex = merged.findIndex(
            (column) =>
              column &&
              typeof column === "object" &&
              "key" in column &&
              column.key === "sku",
          );
          const qtyIndex = merged.findIndex(
            (column) =>
              column &&
              typeof column === "object" &&
              "key" in column &&
              column.key === "quantity",
          );
          if (skuIndex >= 0 && qtyIndex >= 0 && skuIndex > qtyIndex) {
            const next = [...merged];
            const [skuColumn] = next.splice(skuIndex, 1);
            next.splice(qtyIndex, 0, skuColumn);
            merged.length = 0;
            merged.push(...next);
          }

          const skuAfter = merged.findIndex(
            (column) =>
              column &&
              typeof column === "object" &&
              "key" in column &&
              column.key === "sku",
          );
          const barcodeIndex = merged.findIndex(
            (column) =>
              column &&
              typeof column === "object" &&
              "key" in column &&
              column.key === "barcode",
          );
          if (
            skuAfter >= 0 &&
            barcodeIndex >= 0 &&
            barcodeIndex !== skuAfter + 1
          ) {
            const [barcodeColumn] = merged.splice(barcodeIndex, 1);
            const insertAt =
              barcodeIndex < skuAfter ? skuAfter : skuAfter + 1;
            merged.splice(insertAt, 0, barcodeColumn);
          }
          return merged;
        })()
      : defaults.columns,
    selectedCustomFields: Array.isArray(input.selectedCustomFields)
      ? input.selectedCustomFields
          .filter(
            (
              entry,
            ): entry is {
              id: string;
              name: string;
              width?: number;
              namespace?: string;
              key?: string;
            } =>
              Boolean(
                entry &&
                  typeof entry === "object" &&
                  typeof (entry as { id?: unknown }).id === "string" &&
                  (entry as { id: string }).id,
              ),
          )
          .map((entry) => {
            const widthRaw = entry.width;
            const width =
              typeof widthRaw === "number" && Number.isFinite(widthRaw)
                ? Math.max(1, widthRaw)
                : undefined;
            const namespace =
              typeof entry.namespace === "string" && entry.namespace
                ? entry.namespace
                : undefined;
            const key =
              typeof entry.key === "string" && entry.key ? entry.key : undefined;
            return {
              id: entry.id,
              name:
                typeof entry.name === "string" && entry.name.trim()
                  ? entry.name.trim()
                  : "Custom field",
              ...(width != null ? { width } : {}),
              ...(namespace ? { namespace } : {}),
              ...(key ? { key } : {}),
            };
          })
      : defaults.selectedCustomFields,
    totals: isPremiumSales
      ? {
          ...totals,
          showPaidAmount: true,
          showBalanceDue: true,
          ...(needsLookUpgrade
            ? {
                paymentStatusStyle: defaults.totals.paymentStatusStyle,
                showSubtotal: defaults.totals.showSubtotal,
                showTaxLines: defaults.totals.showTaxLines,
                showDiscountAmount: defaults.totals.showDiscountAmount,
                showShippingPrice: defaults.totals.showShippingPrice,
                showVatAmount: defaults.totals.showVatAmount,
                subtotalLabel: defaults.totals.subtotalLabel,
                discountAmountLabel: defaults.totals.discountAmountLabel,
                shippingPriceLabel: defaults.totals.shippingPriceLabel,
                vatAmountLabel: defaults.totals.vatAmountLabel,
                paidAmountLabel: defaults.totals.paidAmountLabel,
                balanceDueLabel: defaults.totals.balanceDueLabel,
                totalLabel: defaults.totals.totalLabel,
              }
            : {}),
        }
      : totals,
  };
}

export type { StoreDetails };
export { formatStoreAddressLines };

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  mapCurrentSalesOrderLineItems,
  mapCurrentSalesOrderTotals,
} from "../app/sales-order-current-mapper.ts";
import {
  defaultTemplateSettings,
  type SalesOrderDocumentData,
} from "../app/sales-order-document.ts";
import {
  buildSalesOrderPdfBytes,
  primePdfFontsFromBase64,
} from "../app/sales-order-pdf.ts";
import { emptyStoreDetails } from "../app/store-details.ts";
import {
  executeAdminGraphql,
  ShopifyOrderFetchError,
} from "../app/shopify-order-pagination.server.ts";
import {
  orderGidFromOrdersEditedRawBody,
  orderGidFromOrdersUpdatedRawBody,
  toShopifyOrderGid,
} from "../app/webhook-order-events.ts";
import { formatMoneyAmount } from "../app/money.ts";
import { currentLine, currentOrderTotals, moneyBag } from "./helpers.ts";
import { extractPdfText } from "./pdf-text.mjs";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function so0025Document(): SalesOrderDocumentData {
  const remainderQty = 198;
  const syntheticLines = Array.from({ length: 25 }, (_, index) => {
    const qty = index === 24 ? remainderQty - 24 * 8 : 8;
    return currentLine({
      id: `gid://shopify/LineItem/synthetic-${index + 1}`,
      title: `Synthetic fixture line ${index + 1}`,
      sku: `SYN-${index + 1}`,
      quantity: qty,
      currentQuantity: qty,
      originalUnitPriceSet: moneyBag(index === 24 ? "4.50" : "3.25"),
      priceAfterAllDiscountsBeforeTaxesSet: moneyBag(
        index === 24 ? "20.50" : formatMoneyAmount(String(qty * 3.25), "EUR") || "0.00",
      ),
    });
  });
  const first24Amount = syntheticLines
    .slice(0, 24)
    .reduce(
      (sum, line) =>
        sum + Number(line.priceAfterAllDiscountsBeforeTaxesSet.shopMoney.amount),
      0,
    );
  const lastAmount = (668.5 - first24Amount).toFixed(2);
  const lastQty = remainderQty - 24 * 8;
  syntheticLines[24] = currentLine({
    id: "gid://shopify/LineItem/synthetic-25",
    title: "Synthetic fixture line 25",
    sku: "SYN-25",
    quantity: lastQty,
    currentQuantity: lastQty,
    originalUnitPriceSet: moneyBag((Number(lastAmount) / lastQty).toFixed(2)),
    priceAfterAllDiscountsBeforeTaxesSet: moneyBag(lastAmount),
  });
  const mapped = mapCurrentSalesOrderLineItems(
    [
      currentLine({
        id: "gid://shopify/LineItem/nokia",
        title: "Nokia 105",
        sku: "SRV0147B",
        quantity: 5,
        currentQuantity: 1,
        originalUnitPriceSet: moneyBag("12.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
      }),
      currentLine({
        id: "gid://shopify/LineItem/powerbank",
        title: "Jellico P52 Powerbank",
        sku: "SRV0169-B",
        quantity: 2,
        currentQuantity: 0,
        originalUnitPriceSet: moneyBag("8.00"),
        priceAfterAllDiscountsBeforeTaxesSet: moneyBag("0.00"),
      }),
      ...syntheticLines,
    ],
    { currencyCode: "EUR", taxesIncluded: false, currentTotalDiscounts: "0.00" },
  );
  const totals = mapCurrentSalesOrderTotals(
    currentOrderTotals({
      currentSubtotalLineItemsQuantity: 199,
      currentSubtotalPriceSet: moneyBag("680.50"),
      currentTotalPriceSet: moneyBag("680.50"),
      totalOutstandingSet: moneyBag("680.50"),
    }),
    mapped,
  );
  return {
    id: "gid://shopify/Order/19100548104506",
    name: "#1030",
    createdAt: "2026-12-16T00:00:00Z",
    expectedShipmentDate: "",
    paymentMethod: "Manual",
    email: null,
    phone: null,
    customerId: null,
    customerName: "Fixture customer",
    billing: {
      company: "",
      companyId: "",
      name: "Fixture customer",
      address: [],
      phone: "",
      email: "",
      taxId: "",
      vatNumber: "",
    },
    shipping: {
      company: "",
      companyId: "",
      name: "Fixture customer",
      address: [],
      phone: "",
      email: "",
      taxId: "",
      vatNumber: "",
    },
    customer: {
      company: "",
      companyId: "",
      name: "Fixture customer",
      address: [],
      phone: "",
      email: "",
      taxId: "",
      vatNumber: "",
      metafields: {},
    },
    terms: "Due on Receipt",
    orderNote: "",
    lineItems: mapped.lineItems.map((item) => ({
      title: item.title,
      variantTitle: item.variantTitle,
      imageUrl: item.imageUrl,
      quantity: item.quantity,
      rate: item.rate,
      compareAtPrice: item.compareAtPrice,
      discount: item.discount,
      discountPercentage: item.discountPercentage,
      taxPercentage: "0.00%",
      taxAmount: "0.00",
      amount: item.amount,
      sku: item.sku,
      barcode: item.barcode,
    })),
    subtotal: totals.subtotal,
    discount: totals.discount,
    shippingPrice: totals.shippingPrice,
    tax: totals.tax,
    total: totals.total,
    paidAmount: totals.paidAmount,
    balanceDue: totals.balanceDue,
    refundedAmount: totals.refundedAmount,
    financialStatus: "PENDING",
    currencyCode: "EUR",
    taxSummary: [],
    documentNumber: "SO-0025",
  };
}

describe("webhook large IDs and API recovery", () => {
  it("extracts a large orders/edited order_id from the raw body", () => {
    const raw =
      '{"order_edit":{"id":78912328793123782,"order_id":820982911946154508}}';
    assert.equal(
      orderGidFromOrdersEditedRawBody(raw),
      "gid://shopify/Order/820982911946154508",
    );
    assert.equal(
      toShopifyOrderGid("820982911946154508"),
      "gid://shopify/Order/820982911946154508",
    );
    const unsafeParsedId = Number("820982911946154508");
    assert.equal(toShopifyOrderGid(unsafeParsedId), null);
  });

  it("extracts a large orders/updated id from the raw body", () => {
    const raw =
      '{"id":820982911946154508,"admin_graphql_api_id":"gid://shopify/Order/820982911946154508"}';
    assert.equal(
      orderGidFromOrdersUpdatedRawBody(raw),
      "gid://shopify/Order/820982911946154508",
    );
  });

  it("fails closed on HTTP 401", async () => {
    const admin = { graphql: async () => jsonResponse(401, {}) };
    await assert.rejects(
      () => executeAdminGraphql(admin, "query { shop { name } }"),
      (error: unknown) =>
        error instanceof ShopifyOrderFetchError && error.status === 401,
    );
  });

  it("fails closed on HTTP 5xx", async () => {
    const admin = { graphql: async () => jsonResponse(503, {}) };
    await assert.rejects(
      () => executeAdminGraphql(admin, "query { shop { name } }"),
      (error: unknown) =>
        error instanceof ShopifyOrderFetchError && error.code === "upstream",
    );
  });

  it("fails closed on GraphQL partial data", async () => {
    const admin = {
      graphql: async () =>
        jsonResponse(200, {
          data: { order: { id: "gid://shopify/Order/1" } },
          errors: [{ message: "partial" }],
        }),
    };
    await assert.rejects(
      () => executeAdminGraphql(admin, "query { shop { name } }"),
      (error: unknown) =>
        error instanceof ShopifyOrderFetchError && error.code === "partial-data",
    );
  });

  it("fails closed on network errors", async () => {
    const admin = {
      graphql: async () => {
        throw new Error("offline");
      },
    };
    await assert.rejects(
      () => executeAdminGraphql(admin, "query { shop { name } }"),
      (error: unknown) =>
        error instanceof ShopifyOrderFetchError && error.code === "network",
    );
  });
});

describe("synthetic Sales Order PDF text", () => {
  it("renders Nokia current values and omits the removed Powerbank", async () => {
    primePdfFontsFromBase64({
      regular: readFileSync("public/fonts/NotoSans-Regular.ttf").toString("base64"),
      bold: readFileSync("public/fonts/NotoSans-Bold.ttf").toString("base64"),
    });
    const pdf = await buildSalesOrderPdfBytes({
      order: so0025Document(),
      settings: defaultTemplateSettings("Sales Order"),
      storeDetails: { ...emptyStoreDetails, name: "Fixture Store" },
      templateId: "sales-standard",
    });
    const text = extractPdfText(pdf);
    assert.equal(pdf.byteLength > 500, true);
    assert.match(text, /Nokia 105/);
    assert.match(text, /12,00|12\.00/);
    assert.match(text, /680,50|680\.50/);
    assert.match(text, /SO-0025/);
    assert.doesNotMatch(text, /Jellico P52 Powerbank/);
    assert.doesNotMatch(text, /2,40|2\.40/);
  });

  it("issued invoice PDF fixture still uses historical quantity and amount", async () => {
    primePdfFontsFromBase64({
      regular: readFileSync("public/fonts/NotoSans-Regular.ttf").toString("base64"),
      bold: readFileSync("public/fonts/NotoSans-Bold.ttf").toString("base64"),
    });
    const issued = so0025Document();
    issued.lineItems = [
      {
        title: "Nokia 105",
        variantTitle: "",
        imageUrl: "",
        quantity: "5,00",
        rate: "12.00",
        compareAtPrice: "",
        discount: "0.00",
        discountPercentage: "0.00%",
        taxPercentage: "0.00%",
        taxAmount: "0.00",
        amount: "60.00",
        sku: "SRV0147B",
        barcode: "",
      },
    ];
    issued.subtotal = "60.00";
    issued.total = "60.00";
    issued.balanceDue = "60.00";
    issued.documentNumber = "INV-000001";
    const pdf = await buildSalesOrderPdfBytes({
      order: issued,
      settings: defaultTemplateSettings("Invoice", "invoice-standard"),
      storeDetails: { ...emptyStoreDetails, name: "Fixture Store" },
      templateId: "invoice-standard",
    });
    const text = extractPdfText(pdf);
    assert.match(text, /Nokia 105/);
    assert.match(text, /5,00|5\.00/);
    assert.match(text, /60,00|60\.00/);
  });
});

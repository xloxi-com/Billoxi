import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  applyInvoiceFinancialSnapshot,
  applyIssuedCreditNotesToOutstanding,
  captureInvoiceFinancialSnapshot,
} from "../app/invoice-financial-snapshot.ts";
import {
  adaptDocumentForCreditNote,
  defaultTemplateSettings,
  type SalesOrderDocumentData,
} from "../app/sales-order-document.ts";
import {
  buildSalesOrderPdfBytes,
  primePdfFontsFromBase64,
} from "../app/sales-order-pdf.ts";
import { emptyStoreDetails } from "../app/store-details.ts";
import { currentLine, currentOrderTotals, moneyBag } from "./helpers.ts";
import { extractPdfText } from "./pdf-text.mjs";

function so0025CurrentDocument(): SalesOrderDocumentData {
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
        index === 24 ? "20.50" : (qty * 3.25).toFixed(2),
      ),
    });
  });
  const nokia = currentLine({
    id: "gid://shopify/LineItem/nokia",
    title: "Nokia 105",
    sku: "SRV0147B",
    quantity: 1,
    currentQuantity: 1,
    originalUnitPriceSet: moneyBag("12.00"),
    priceAfterAllDiscountsBeforeTaxesSet: moneyBag("12.00"),
  });
  const lineItems = [...syntheticLines, nokia];
  const totals = currentOrderTotals({
    currentSubtotalPriceSet: moneyBag("680.50"),
    currentTotalPriceSet: moneyBag("680.50"),
    currentTotalTaxSet: moneyBag("0.00"),
    totalOutstandingSet: moneyBag("680.50"),
  });
  return {
    id: "gid://shopify/Order/19100548104506",
    name: "#1030",
    createdAt: "2026-12-01T00:00:00.000Z",
    expectedShipmentDate: "",
    paymentMethod: "",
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
    },
    terms: "Due on Receipt",
    orderNote: "",
    lineItems,
    subtotal: "680.50",
    discount: "0.00",
    shippingPrice: "0.00",
    tax: "0.00",
    total: "680.50",
    taxSummary: [],
    paidAmount: "0.00",
    refundedAmount: "0.00",
    financialStatus: "PENDING",
    balanceDue: "680.50",
    ...totals,
  } as unknown as SalesOrderDocumentData;
}

describe("credit note invoice identity", () => {
  it("credit notes are created and loaded by invoiceId", () => {
    const status = readFileSync("app/order-credit-note-status.server.ts", "utf8");
    const lifecycle = readFileSync("app/invoice-lifecycle.server.ts", "utf8");
    const issuance = readFileSync("app/invoice-issuance.server.ts", "utf8");
    const detail = readFileSync("app/routes/app.sales-order.$orderId.tsx", "utf8");
    assert.match(status, /"invoiceId" = \$\{invoice\.id\}/);
    assert.match(status, /reserveDocumentNumber/);
    assert.match(lifecycle, /invoiceIsFullyCredited/);
    assert.match(lifecycle, /AND id = \$\{invoiceId\}/);
    assert.match(issuance, /loadIssuedCreditNoteDocument/);
    assert.match(issuance, /resolveInvoiceLinkTarget/);
    assert.doesNotMatch(issuance, /pickCurrentInvoice/);
    assert.match(detail, /getCreditNoteMetaByInvoiceId/);
    assert.match(status, /AND "invoiceId" = \$\{invoice.id\}/);
    assert.match(status, /row.invoiceId !== currentInvoiceId/);
  });

  it("partial credit does not reduce outstanding twice when Shopify already refunded", () => {
    const current = so0025CurrentDocument();
    const snapshot = captureInvoiceFinancialSnapshot({
      shop: "fixture.myshopify.com",
      orderGid: current.id,
      document: current,
    });
    const issued = applyInvoiceFinancialSnapshot(current, snapshot);
    const afterPartial = applyIssuedCreditNotesToOutstanding(
      { ...issued, refundedAmount: "0.00", balanceDue: "680.50" },
      "100.00",
      snapshot,
    );
    assert.equal(afterPartial.balanceDue, "580.50");
    const refunded = applyIssuedCreditNotesToOutstanding(
      { ...issued, refundedAmount: "100.00", balanceDue: "580.50" },
      "100.00",
      snapshot,
    );
    assert.equal(refunded.balanceDue, "580.50");
  });

  it("renders original and replacement credit note PDFs against the correct invoice", async () => {
    primePdfFontsFromBase64({
      regular: readFileSync("public/fonts/NotoSans-Regular.ttf").toString("base64"),
      bold: readFileSync("public/fonts/NotoSans-Bold.ttf").toString("base64"),
    });
    const current = so0025CurrentDocument();
    const snapshot = captureInvoiceFinancialSnapshot({
      shop: "fixture.myshopify.com",
      orderGid: current.id,
      document: current,
    });
    const original = applyInvoiceFinancialSnapshot(current, snapshot);
    original.documentNumber = "INV-000004";
    const replacement = applyInvoiceFinancialSnapshot(current, snapshot);
    replacement.documentNumber = "INV-000005";

    const originalCredit = adaptDocumentForCreditNote(
      { ...original, refundedAmount: "680.50" },
      null,
    );
    originalCredit.documentNumber = "CN-0001";
    const replacementCredit = adaptDocumentForCreditNote(
      { ...replacement, refundedAmount: "100.00" },
      null,
    );
    replacementCredit.documentNumber = "CN-0002";

    const originalPdf = await buildSalesOrderPdfBytes({
      order: originalCredit,
      settings: defaultTemplateSettings("Credit Note", "credit-standard"),
      storeDetails: { ...emptyStoreDetails, name: "Fixture Store" },
      templateId: "credit-standard",
    });
    const replacementPdf = await buildSalesOrderPdfBytes({
      order: replacementCredit,
      settings: defaultTemplateSettings("Credit Note", "credit-standard"),
      storeDetails: { ...emptyStoreDetails, name: "Fixture Store" },
      templateId: "credit-standard",
    });
    const originalText = extractPdfText(originalPdf);
    const replacementText = extractPdfText(replacementPdf);
    assert.match(originalText, /CN-0001/);
    assert.match(originalText, /680,50|680\.50/);
    assert.doesNotMatch(originalText, /CN-0002/);
    assert.match(replacementText, /CN-0002/);
    assert.match(replacementText, /100,00|100\.00/);
    assert.doesNotMatch(replacementText, /CN-0001/);
    assert.doesNotMatch(originalText, /Jellico P52 Powerbank/);
    assert.equal(original.lineItems.length, 26);
  });
});

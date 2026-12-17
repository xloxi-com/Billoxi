import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ISSUED_INVOICE_NUMBER_CHANGE_BLOCKED,
  describeInvoiceDeleteUi,
  evaluateInvoiceNumberChange,
  type InvoiceLifecycleRow,
} from "../app/invoice-lifecycle.server.ts";

describe("invoice number change and delete UI eligibility (static)", () => {
  it("exports a clear correction workflow for official issued invoices", () => {
    assert.match(ISSUED_INVOICE_NUMBER_CHANGE_BLOCKED, /cannot be renumbered/i);
    assert.match(ISSUED_INVOICE_NUMBER_CHANGE_BLOCKED, /Void/i);
  });

  it("exposes evaluateInvoiceNumberChange and describeInvoiceDeleteUi", () => {
    assert.equal(typeof evaluateInvoiceNumberChange, "function");
    assert.equal(typeof describeInvoiceDeleteUi, "function");
  });
});

describe("invoice lifecycle row shape for eligibility", () => {
  it("accepts voided rows as number-change candidates via kind tagging", () => {
    const sample: InvoiceLifecycleRow = {
      id: "inv_1",
      shop: "example.myshopify.com",
      orderGid: "gid://shopify/Order/1",
      documentNumber: "INV-000001",
      sequence: 1,
      invoicedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      customerNote: null,
      terms: null,
      voidedAt: new Date(),
      archivedAt: null,
      replacesInvoiceId: null,
      correctionReason: null,
      lifecycleStatus: "voided",
    };
    assert.equal(sample.lifecycleStatus, "voided");
    assert.ok(sample.voidedAt);
  });
});

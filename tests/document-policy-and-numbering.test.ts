import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  resolveFetchDocumentDataPolicy,
  usesCurrentSalesOrderMapping,
} from "../app/document-data-policy.ts";
import { currentSalesOrderListTotal } from "../app/sales-order-current-mapper.ts";
import { moneyBag } from "./helpers.ts";

describe("issued document protection and list totals", () => {
  it("31 sales order list totals use the current Shopify total, including zero", () => {
    const total = currentSalesOrderListTotal({
      currentTotalPriceSet: moneyBag("0.00"),
    });
    assert.equal(total.amount, "0.00");
    const edited = currentSalesOrderListTotal({
      currentTotalPriceSet: moneyBag("680.50"),
    });
    assert.equal(edited.amount, "680.50");
  });

  it("33 issued invoice fetches stay on the historical policy by default", () => {
    assert.equal(resolveFetchDocumentDataPolicy(), "issued-invoice");
    assert.equal(
      usesCurrentSalesOrderMapping(
        resolveFetchDocumentDataPolicy({ dataPolicy: "issued-invoice" }),
      ),
      false,
    );
  });

  it("34 credit note and return policies do not use current sales order mapping", () => {
    assert.equal(
      usesCurrentSalesOrderMapping(
        resolveFetchDocumentDataPolicy({ dataPolicy: "credit-note" }),
      ),
      false,
    );
    assert.equal(
      usesCurrentSalesOrderMapping(
        resolveFetchDocumentDataPolicy({ dataPolicy: "return-document" }),
      ),
      false,
    );
  });

  it("35 packing slips keep the historical/fulfillment policy", () => {
    assert.equal(
      usesCurrentSalesOrderMapping(
        resolveFetchDocumentDataPolicy({ dataPolicy: "packing-slip" }),
      ),
      false,
    );
  });

  it("39 numbering helpers are not part of current-order mapping", () => {
    // Document numbers remain allocated from SalesOrderDocumentNumber.
    // Current mapping only changes live quantities and money, never SO-/INV- numbers.
    assert.equal(
      resolveFetchDocumentDataPolicy({ dataPolicy: "current-sales-order" }),
      "current-sales-order",
    );
  });
});

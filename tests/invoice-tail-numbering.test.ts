import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  defaultNextSequence,
  isAdvancedSequenceFloor,
} from "../app/transaction-number.ts";
import { formatNumberSeriesValue } from "../app/number-series.ts";

describe("invoice tail reclaim and settings helpers", () => {
  it("treats default continuation as not an advanced floor", () => {
    assert.equal(defaultNextSequence("000001", 6), 7);
    assert.equal(isAdvancedSequenceFloor(7, "000001", 6), false);
    assert.equal(isAdvancedSequenceFloor(100, "000001", 6), true);
  });

  it("preserves padding and grows beyond the configured width", () => {
    const entry = { prefix: "INV-", startingNumber: "000100", suffix: "" };
    assert.equal(formatNumberSeriesValue(entry, 100), "INV-000100");
    assert.equal(formatNumberSeriesValue(entry, 1000000), "INV-1000000");
  });

  it("settings preview and next-number editing stay wired to the server allocator", () => {
    const settings = readFileSync("app/routes/app.settings.tsx", "utf8");
    assert.match(settings, /peekNextDocumentNumber/);
    assert.match(settings, /getReclaimableInvoiceTailSequence/);
    assert.match(settings, /validateSeriesSettingsAgainstFloor/);
    assert.match(settings, /livePreviewLines/);
    const engine = readFileSync("app/transaction-number.server.ts", "utf8");
    assert.match(engine, /findReclaimableInvoiceTailSequence/);
    assert.doesNotMatch(engine, /lastAllocatedSequence.*=.*nextSequence/);
  });
});

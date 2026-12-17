import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("invoice test numbering reset UI and guards", () => {
  it("adds an explicit Reset Test Numbering control with confirmation copy", () => {
    const settings = readFileSync("app/routes/app.settings.tsx", "utf8");
    const en = readFileSync("app/admin-locales/en.json", "utf8");
    const reset = readFileSync("app/invoice-test-number-reset.server.ts", "utf8");
    assert.match(settings, /reset-test-numbering/);
    assert.match(settings, /Reset Test Numbering|set.resetTestNumbering/);
    assert.match(settings, /confirmReset/);
    assert.match(en, /"set.resetConfirmTitle": "Reset test numbering\?"/);
    assert.match(
      en,
      /This will restart the eligible test numbering sequence from its configured starting number. Production financial history will not be changed./,
    );
    assert.match(reset, /shopifyTestOrder === true/);
    assert.match(reset, /unknown historical test status/);
    assert.match(reset, /recoverInvoiceTestEvidenceFromShopify/);
    assert.match(reset, /openInvoiceTestNumberingScope/);
    assert.match(reset, /canOpenTestScope/);
    assert.match(reset, /development store/i);
    assert.match(settings, /recover-invoice-test-evidence/);
    assert.match(settings, /canOpenTestScope/);
    assert.match(settings, /openInvoiceTestNumberingScope/);
    assert.match(en, /opens an empty INV- test numbering scope/i);
    assert.doesNotMatch(reset, /spoofedTestConfirmation === true/);
  });
});

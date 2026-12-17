import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("invoice numbering mode isolation (static)", () => {
  it("wires central issuance gate and Return to Live Mode", () => {
    const issuance = readFileSync(
      join("app", "invoice-issuance.server.ts"),
      "utf8",
    );
    assert.match(issuance, /assertInvoiceIssuanceAllowed/);

    const webhook = readFileSync(
      join("app", "routes", "webhooks.orders.paid.tsx"),
      "utf8",
    );
    assert.match(webhook, /genuine-deferred-in-test-mode/);

    const settings = readFileSync(join("app", "routes", "app.settings.tsx"), "utf8");
    assert.match(settings, /return-to-live-numbering/);
    assert.match(settings, /Return to Live Mode|set\.returnToLiveMode/);

    const email = readFileSync(join("app", "send-email.server.ts"), "utf8");
    assert.match(email, /isTestScopedInvoice/);
    assert.match(email, /Test invoices cannot be emailed/);

    const download = readFileSync(
      join("app", "routes", "public.document-download.tsx"),
      "utf8",
    );
    assert.match(download, /isTestScopedInvoice/);

    const mode = readFileSync(
      join("app", "invoice-numbering-mode.server.ts"),
      "utf8",
    );
    assert.match(mode, /TEST INVOICE — NOT A FINANCIAL DOCUMENT/);
    assert.match(mode, /clientClaimedTestOrder/);
    assert.match(mode, /PendingGenuineInvoiceEvent/);

    const migration = readFileSync(
      join(
        "prisma",
        "migrations",
        "20261218023000_invoice_numbering_mode_isolation",
        "migration.sql",
      ),
      "utf8",
    );
    assert.match(migration, /ShopInvoiceNumberingMode/);
    assert.match(migration, /numberingScope/);
  });
});

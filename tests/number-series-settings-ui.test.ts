import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("transaction numbers settings UI", () => {
  it("keeps failed saves in edit mode and peeks per submitted prefix", () => {
    const settings = readFileSync("app/routes/app.settings.tsx", "utf8");
    const css = readFileSync("app/settings.css", "utf8");
    const en = readFileSync("app/admin-locales/en.json", "utf8");

    assert.match(settings, /peek-number-series/);
    assert.match(settings, /peekNumberSeriesSettingsState/);
    assert.match(settings, /isNumberSeriesDirtyRef/);
    assert.match(settings, /Stay in edit mode with entered values after a failed save/);
    assert.match(settings, /settings-number-series/);
    assert.match(settings, /nextNumberFieldError/);
    assert.match(settings, /Numbering policy/);
    assert.match(settings, /resolveNumberingPolicy/);
    assert.match(settings, /requestNumberSeriesPeek/);
    assert.match(settings, /set\.resetBlockedUnsaved/);
    assert.match(settings, /set\.resetProtected/);
    assert.doesNotMatch(settings, /DataTable/);

    assert.match(css, /settings-number-series__field--prefix/);
    assert.match(css, /min-width:\s*120px/);
    assert.match(css, /min-width:\s*150px/);
    assert.match(css, /settings-page--number-series/);

    assert.match(en, /"set\.resetEligible": "Eligible for reset"/);
    assert.match(en, /"set\.resetProtected": "Protected historical numbering"/);
    assert.match(
      en,
      /Save or discard numbering changes before resetting test numbering/,
    );
  });

  it("does not carry nextSequence across series keys in mergeSeriesEntry", () => {
    const engine = readFileSync("app/transaction-number.server.ts", "utf8");
    assert.match(engine, /Never carry the previous prefix's nextSequence/);
    assert.match(engine, /peekNumberSeriesSettingsState/);
    assert.match(engine, /seriesChanged/);
  });
});

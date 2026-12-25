import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node's type-stripping loader requires the TypeScript extension.
import { automaticTranslationLanguage, parseTranslationDisplayLanguage } from "../lib/translation-display-preference.ts";

test("automatic display selects completed output without replacing an episode choice", () => {
  const available = [{ language_code: "en", status: "SUCCEEDED", output: { title: "Available" } }];
  assert.equal(automaticTranslationLanguage("en", false, available), "en");
  assert.equal(automaticTranslationLanguage("en", true, available), null);
  assert.equal(automaticTranslationLanguage("disabled", false, available), null);
  assert.equal(automaticTranslationLanguage("ja", false, available), null);
  for (const status of ["MISSING", "RUNNING", "FAILED"]) {
    assert.equal(automaticTranslationLanguage("en", false, [{ ...available[0], status }]), null);
  }
  assert.equal(automaticTranslationLanguage("en", false, [{ ...available[0], output: null }]), null);
  assert.equal(parseTranslationDisplayLanguage("bad"), "disabled");
  assert.equal(parseTranslationDisplayLanguage(null), "disabled");
});

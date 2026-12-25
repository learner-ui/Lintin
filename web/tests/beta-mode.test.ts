import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node type-stripping requires explicit extensions.
import { assertBetaRequestAllowed, betaPageAllowed } from "../features/beta/beta-mode.ts";

test("Beta permits reads and refuses writes before transport", () => {
  for (const method of ["GET", "HEAD", "get"]) assert.doesNotThrow(() => assertBetaRequestAllowed(true, method));
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.throws(() => assertBetaRequestAllowed(true, method), /Read-only Beta/);
    assert.doesNotThrow(() => assertBetaRequestAllowed(false, method));
  }
});

test("Beta keeps content routes while refusing settings, generation and imports", () => {
  for (const path of ["/dashboard/home", "/dashboard/episodes", "/dashboard/episodes/8612", "/dashboard/search"]) assert.equal(betaPageAllowed(path), true);
  for (const path of ["/dashboard/ask", "/dashboard/settings", "/dashboard/upload", "/dashboard/episodes/upload", "/dashboard/catalog/open"]) assert.equal(betaPageAllowed(path), false);
});

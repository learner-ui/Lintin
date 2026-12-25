import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node strip-types needs the source extension.
import { validateClipSummaryState } from "../app/dashboard/clips/[id]/clip-summary-contract.ts";

test("preserves complete clip summaries and explicit incomplete states", () => {
  const complete = { status: "SUCCEEDED", summary: { title: "片段标题", points: ["片段要点"] }, run_id: "audit-run" };
  assert.equal(validateClipSummaryState(complete), complete);
  for (const status of ["NOT_STARTED", "RUNNING", "FAILED", "STALE"]) {
    const state = { status, summary: null };
    assert.equal(validateClipSummaryState(state), state);
  }
});

test("rejects malformed or contradictory summary responses instead of inventing success", () => {
  for (const value of [null, [], "ok", {}, { status: "UNKNOWN", summary: null },
    { status: "SUCCEEDED", summary: null }, { status: "RUNNING" },
    { status: "RUNNING", summary: { title: "标题", points: ["要点"] } },
    ...[{}, [], { title: " " , points: ["要点"] }, { title: "标题", points: [] },
      { title: "标题", points: [1] }, { title: "标题", points: [" " ] }].map(summary => ({ status: "SUCCEEDED", summary }))]) {
    assert.throws(() => validateClipSummaryState(value));
  }
});

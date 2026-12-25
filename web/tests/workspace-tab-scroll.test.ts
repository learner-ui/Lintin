import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { resolveTabScrollTarget } from "../app/dashboard/episodes/[id]/workspace-tab-scroll.ts";

// Exact table measured on the reference at 1440x560 (sticky threshold 205).
const S = 205;
const MAX = 3463;

test("restores an exact memory when the header is not yet collapsed", () => {
  assert.equal(resolveTabScrollTarget({ current: 0, saved: 500, threshold: S, maxScrollTop: MAX }), 500); // T3
  assert.equal(resolveTabScrollTarget({ current: 30, saved: 50, threshold: S, maxScrollTop: MAX }), 50); // X1
  assert.equal(resolveTabScrollTarget({ current: 100, saved: 205, threshold: S, maxScrollTop: MAX }), 205); // T2
});

test("never un-collapses the header: a collapsed header clamps shallow memory up to the threshold", () => {
  assert.equal(resolveTabScrollTarget({ current: 500, saved: 100, threshold: S, maxScrollTop: MAX }), 205); // T2
  assert.equal(resolveTabScrollTarget({ current: 240, saved: 30, threshold: S, maxScrollTop: MAX }), 205); // X2
  assert.equal(resolveTabScrollTarget({ current: 205, saved: 250, threshold: S, maxScrollTop: MAX }), 250); // T1
  assert.equal(resolveTabScrollTarget({ current: 205, saved: 500, threshold: S, maxScrollTop: MAX }), 500); // T2
});

test("a tab without memory opens at its content top but keeps the header as collapsed as it was", () => {
  assert.equal(resolveTabScrollTarget({ current: 250, saved: undefined, threshold: S, maxScrollTop: MAX }), 205); // T1
  assert.equal(resolveTabScrollTarget({ current: 180, saved: undefined, threshold: S, maxScrollTop: MAX }), 180); // C2
  assert.equal(resolveTabScrollTarget({ current: 50, saved: 0, threshold: S, maxScrollTop: MAX }), 50); // X1: saved 0 is no memory
  assert.equal(resolveTabScrollTarget({ current: 0, saved: 0, threshold: S, maxScrollTop: MAX }), 0);
});

test("clamps to the incoming tab's reachable range and never goes negative", () => {
  assert.equal(resolveTabScrollTarget({ current: 500, saved: 900, threshold: S, maxScrollTop: 292 }), 292);
  assert.equal(resolveTabScrollTarget({ current: 500, saved: undefined, threshold: S, maxScrollTop: 120 }), 120);
  assert.equal(resolveTabScrollTarget({ current: -5, saved: undefined, threshold: S, maxScrollTop: MAX }), 0);
  assert.equal(resolveTabScrollTarget({ current: 10, saved: 40, threshold: S, maxScrollTop: 0 }), 0);
});

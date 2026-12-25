import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Native Node type stripping needs the extension.
import { transcriptClipRange } from "../lib/transcript-clip-range.ts";

test("explicit selections retain both chosen times without paragraph expansion", () => {
  assert.deepEqual(transcriptClipRange({ start_seconds: 20, end_seconds: 40 }), { start_seconds: 20, end_seconds: 40 });
});
test("a zero-length explicit selection retains the minimum playable duration", () => {
  assert.deepEqual(transcriptClipRange({ start_seconds: 20, end_seconds: 20 }), { start_seconds: 20, end_seconds: 20.5 });
});

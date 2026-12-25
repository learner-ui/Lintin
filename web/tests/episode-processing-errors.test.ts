import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node's type-stripping loader requires the TypeScript extension.
import { presentProcessingError } from "../app/dashboard/episodes/[id]/episode-processing-errors.ts";

const text = (zh: string) => zh;

test("failed AI cleanup retains transcript and tells the user to retry only AI", () => {
  const message = presentProcessingError("post-processing failed: Invalid transcript cleanup output: segments.142.changes.0.target", text);
  assert.match(message, /原始转录已保留/);
  assert.match(message, /仅重试 AI/);
  assert.doesNotMatch(message, /segments\.142/);
});

test("network, authentication and uncertain ASR failures have distinct guidance", () => {
  assert.match(presentProcessingError("[SSL: WRONG_VERSION_NUMBER]", text), /HTTP\/HTTPS/);
  assert.match(presentProcessingError("HTTP 401 unauthorized", text), /API Key/);
  assert.match(presentProcessingError("HTTP 429", text), /限流/);
  assert.match(presentProcessingError("request outcome is unknown after transport failure", text), /没有自动重传/);
  assert.equal(presentProcessingError("specific source error", text), "specific source error");
});

import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { shouldShowTranscriptFollowLocator } from "../app/dashboard/episodes/[id]/transcript/transcript-follow-state.ts";

test("shows the transcript follow locator only while an active sentence is not being followed", () => {
  assert.equal(shouldShowTranscriptFollowLocator(true, false), true);
  assert.equal(shouldShowTranscriptFollowLocator(true, true), false);
  assert.equal(shouldShowTranscriptFollowLocator(false, false), false);
  assert.equal(shouldShowTranscriptFollowLocator(false, true), false);
});

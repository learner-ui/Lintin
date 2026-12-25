import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node type stripping needs the extension.
import { shownotesTimestamps } from "../app/dashboard/episodes/[id]/shownotes-timestamps.ts";

test("publisher timestamps retain original offsets and support hours and long minutes", () => {
  const source = "内容 [05:58]，新闻 [01:36]\n1:02:03 75:10";
  const cues = shownotesTimestamps(source);
  assert.deepEqual(cues.map(c => c.seconds), [358, 96, 3723, 4510]);
  for (const cue of cues) assert.equal(source.slice(cue.start, cue.end), cue.label);
});
test("invalid, URL-embedded and out-of-duration values stay as publisher text", () => {
  assert.deepEqual(shownotesTimestamps("99:99 1:60:00 https://host/05:58 x05:58 00:30", 30), []);
  assert.deepEqual(shownotesTimestamps("[00:00] [00:29] [00:30]", 30).map(c => c.seconds), [0, 29]);
});

test("fullwidth publisher chapter separators preserve the visible original", () => {
  const cues = shownotesTimestamps("00：00　开场\n01：25　司法互助\n01：04：13 小时章节\n02:15:14 美甲O2O", 14000);
  assert.deepEqual(cues.map(c => c.seconds), [0, 85, 3853, 8114]);
  assert.equal(cues[1].label, "01：25");
  assert.deepEqual(shownotesTimestamps("01：60：00 99：99"), []);
});

test("URL queries and fragments never become local chapter controls", () => {
  assert.deepEqual(shownotesTimestamps("https://example.com/?t=05:58 https://example.com/#t=01：25 www.example.com/?q=01:00"), []);
  assert.equal(shownotesTimestamps("https://example.com/?t=05:58 后面 [01:25]")[0].seconds, 85);
});

import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the TypeScript extension.
import { transcriptSpeakerLabel, transcriptSpeakerTone } from "../app/dashboard/episodes/[id]/transcript/transcript-speakers.ts";

test("normalizes provider identifiers without renumbering existing display labels", () => {
  for (const [raw, expected] of [
    ["A", "Speaker 1"], ["B", "Speaker 2"], ["speaker_0", "Speaker 1"],
    ["speaker_1", "Speaker 2"], ["Speaker 1", "Speaker 1"],
    ["", "Unknown Speaker"], ["unknown", "Unknown Speaker"], ["徐涛", "徐涛"],
  ]) assert.equal(transcriptSpeakerLabel(raw), expected);
  assert.equal(transcriptSpeakerLabel(null), "Unknown Speaker");
});

test("resolves display names without changing raw IDs or unresolved speakers", () => {
  const names = { A: { display_name: "Mengyi", source: "single_host_credit", evidence: "主播: Mengyi" } };
  assert.equal(transcriptSpeakerLabel("A", names), "Mengyi");
  assert.equal(transcriptSpeakerLabel("B", names), "Speaker 2");
  assert.equal(transcriptSpeakerLabel(null, names), "Unknown Speaker");
  assert.equal(transcriptSpeakerTone(transcriptSpeakerLabel("A", names)), transcriptSpeakerTone("Mengyi"));
});

test("matches the seven observed Podwise speaker label tones by display name", () => {
  const observed = { "Speaker 1": 6, "Speaker 2": 0, "Unknown Speaker": 2,
    "刘飞": 3, "潇磊": 1, Mengyi: 2, "徐涛": 0,
    "Matthew Berman": 3, Tibo: 6, "David Senra": 4, "张晶": 5 };
  // The evidence set covers every label tone; names stay stable across episodes.
  for (const [name, tone] of Object.entries(observed)) assert.equal(transcriptSpeakerTone(name), tone, name);
  assert.equal(new Set(Object.values(observed)).size, 7);
});

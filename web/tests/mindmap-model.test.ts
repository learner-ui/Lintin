import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { clampScale, compactRootTitle, defaultCollapsedMindmapKeys, finiteTimestamp, graphCategory10, mindmapTimeLabel, safeFilename, toMarkdown, toMarkmapData } from "../features/mindmap/mindmap-model.ts";

const formatTime = mindmapTimeLabel;

for (const name of ["Short fact", "A complete fact whose necessary qualification must never be truncated by its renderer.", "LPDDR6 is a technical identifier", "投资计划尚未确认，不能改成已经投资。", "Only chapter"]) {
  test(`keeps the authored fact intact and never invents quotation leaves: ${name}`, () => {
    const source = { name: "Episode", children: [{ name: "Chapter", timestamp: null, children: [name] }] };
    const before = JSON.stringify(source);
    const result = toMarkmapData(source, formatTime);
    assert.equal(JSON.stringify(source), before);
    assert.equal(result.children.length, 1);
    assert.equal(result.children[0].children.length, 1);
    assert.equal(result.children[0].children[0].children.length, 0);
    assert.ok(result.children[0].children[0].content.includes(name));
    assert.doesNotMatch(result.children[0].content, /data-locate-seconds/);
  });
}

test("Part chapters keep their locate control but deeper facts do not", () => {
  const result = toMarkmapData({name: "Long interview", children: [{
    name: "Part 1", kind: "group", timestamp: 0, children: [{
      name: "Chapter 1", kind: "chapter", timestamp: 12,
      children: [{name: "Fact", timestamp: 18}],
    }],
  }]}, formatTime);
  assert.match(result.children[0].children[0].content, /data-locate-seconds="12"/);
  assert.doesNotMatch(result.children[0].children[0].children[0].content, /data-locate-seconds/);
});

test("projects graph data without leaking unescaped model text", () => {
  const projected = toMarkmapData({
    name: "Root <unsafe>",
    children: [{
      name: "Source & facts\n译文 <script>",
      timestamp: 65,
      children: [{ name: "Leaf", timestamp: 72 }],
    }],
  }, formatTime, false);

  assert.match(projected.content, /Root &lt;unsafe&gt;/);
  assert.equal(projected.children[0]?.payload?.fold, 2);
  assert.equal(projected.children[0]?.payload?.timestamp, 65);
  assert.match(projected.children[0]?.content || "", /mindmap-node-time/);
  assert.match(projected.children[0]?.content || "", /<button type="button" class="mindmap-node-time" data-locate-seconds="65"/);
  assert.match(projected.children[0]?.content || "", /aria-label="Locate transcript at 01:05"/);
  assert.match(projected.children[0]?.content || "", /Source &amp; facts/);
  assert.match(projected.children[0]?.content || "", /is-translation/);
  assert.doesNotMatch(projected.children[0]?.content || "", /<script>/);
  assert.equal(projected.children[0]?.children[0]?.payload?.timestamp, 72);
  assert.doesNotMatch(projected.children[0]?.children[0]?.content || "", /mindmap-node-time|data-locate-seconds/);
});

test("Part containers do not hide chapter topics in either default projection", () => {
  const source = { name: "Long episode", children: [{
    name: "Part", kind: "group" as const, timestamp: 0, children: [{
      name: "Chapter", kind: "chapter" as const, timestamp: 12, children: [{
        name: "Topic", children: [{ name: "Authored fact" }],
      }, { name: "Legacy terminal" }],
    }],
  }] };
  const before = JSON.stringify(source);
  const graph = toMarkmapData(source, formatTime);
  const part = graph.children[0];
  const chapter = part.children[0];
  assert.equal(part.payload?.fold, 0);
  assert.equal(chapter.payload?.fold, 0);
  assert.equal(chapter.children[0].payload?.fold, 1);
  assert.equal(chapter.children[0].children[0].payload?.fold, 0);
  assert.equal(chapter.children[1].payload?.fold, 0);
  assert.deepEqual([...defaultCollapsedMindmapKeys(source.children)], ["0:0:Part/0:12:Chapter/0::Topic"]);
  const expanded = toMarkmapData(source, formatTime, false);
  const assertExpanded = (node: typeof expanded) => {
    node.children.forEach((child) => { assert.equal(child.payload?.fold, 2); assertExpanded(child); });
  };
  assertExpanded(expanded);
  assert.equal(JSON.stringify(source), before);
});


test("keeps authored nested branches and folds only the smallest graph layer", () => {
  const projected = toMarkmapData({
    name: "Episode",
    children: [{
      name: "First branch",
      children: [{
        name: "Second layer",
        children: [{ name: "Smallest layer" }],
      }],
    }, { name: "Second branch" }, { name: "Third branch" }],
  }, formatTime, true);

  assert.equal(projected.children.length, 3);
  assert.equal(projected.payload?.branchColor, graphCategory10[0]);
  assert.equal(projected.children[0]?.payload?.fold, 0);
  assert.equal(projected.children[0]?.children[0]?.payload?.fold, 1);
  assert.equal(projected.children[0]?.children[0]?.children[0]?.content.includes("Smallest layer"), true);
  assert.equal(projected.children[0]?.children[0]?.children[0]?.payload?.fold, 0);
  assert.equal(projected.children[1]?.payload?.branchColor, graphCategory10[2]);
  assert.equal(projected.children[2]?.payload?.branchColor, graphCategory10[3]);
});

test("shows the second outline level while collapsing its expandable nodes", () => {
  const nodes = [{
    name: "Section",
    children: [{
      name: "Topic",
      children: [{ name: "Evidence" }],
    }],
  }];
  const collapsed = defaultCollapsedMindmapKeys(nodes);

  assert.equal(collapsed.has("0::Section"), false);
  assert.equal(collapsed.has("0::Section/0::Topic"), true);
  assert.equal(collapsed.has("0::Section/0::Topic/0::Evidence"), false);

  const deeper = [{
    name: "Section",
    children: [{
      name: "Topic",
      children: [{
        name: "Evidence group",
        children: [{ name: "Transcript sentence" }],
      }],
    }],
  }];
  const deeperCollapsed = defaultCollapsedMindmapKeys(deeper);
  assert.equal(deeperCollapsed.has("0::Section/0::Topic"), true);
  assert.equal(deeperCollapsed.has("0::Section/0::Topic/0::Evidence group"), true);
});


test("keeps export and display helpers deterministic at their boundaries", () => {
  assert.equal(mindmapTimeLabel(), "--:--");
  assert.equal(mindmapTimeLabel(Number.NaN), "--:--");
  assert.equal(mindmapTimeLabel(Number.POSITIVE_INFINITY), "--:--");
  assert.equal(mindmapTimeLabel(-1), "00:00");
  assert.equal(mindmapTimeLabel(0), "00:00");
  assert.equal(mindmapTimeLabel(65), "01:05");
  assert.equal(mindmapTimeLabel(3599.6), "60:00");
  assert.equal(clampScale(-10), 0.3);
  assert.equal(clampScale(99), 1.7);
  assert.equal(clampScale(Number.NaN), 1);
  assert.equal(finiteTimestamp(Number.POSITIVE_INFINITY), null);
  assert.equal(safeFilename('bad/:*?"<>|name'), "bad--------name");
  assert.equal(compactRootTitle("  first line\nsecond line  "), "first line\nsecond line");
  assert.equal(compactRootTitle("12345678901234567890"), "123456789012345678...");
  assert.match(
    toMarkdown({ name: "Episode", children: [{ name: "Topic", timestamp: 65, children: ["Fact"] }] }, "Mind map", formatTime),
    /^# Episode\n\n## 01:05 Topic\n- Fact$/,
  );
});

import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { translatedChapterEntries, projectedMindmap } from "../app/dashboard/episodes/[id]/episode-translation.ts";
import type { AIKnowledge, EpisodeTranslationOutput } from "../app/dashboard/episodes/[id]/episode-types";

test("translated Outlines reuse graph labels and correctly indexed source previews", () => {
  const source: AIKnowledge = {
    outline: [{title: "News", source_outline_index: 1}, {title: "Explanation", source_outline_index: null}],
    mindmap: {children: [{name: "News"}, {name: "Explanation"}]},
  };
  const translation = {
    outline: [{title: "Wrong", preview: "Wrong paragraph"}, {title: "Other wording", preview: "Correct paragraph"}],
    mindmap: {children: [{name: "资讯"}, {name: "解读", children: ["已生成的事实"]}]},
  } as EpisodeTranslationOutput;
  assert.deepEqual(translatedChapterEntries(source, translation), [
    {title: "资讯", preview: "Correct paragraph", group: undefined},
    {title: "解读", preview: "已生成的事实", group: undefined},
  ]);
  assert.equal(source.outline?.[0].title, "News");
});

test("translated Parts and nested chapters share the graph's exact wording", () => {
  const source: AIKnowledge = {
    outline: [{title: "Question", group: "Part 1"}],
    mindmap: {children: [{name: "Part 1", kind: "group", children: [{name: "Question", kind: "chapter", timestamp: 12}]}]},
  };
  const translation = {outline: [{title: "Different", preview: "回答"}], mindmap: {children: [{name: "第一部分", children: [{name: "问题"}]}]}} as EpisodeTranslationOutput;
  const outline = translatedChapterEntries(source, translation);
  const graph = projectedMindmap(source.mindmap!, translation.mindmap, "translation_only");
  assert.equal(outline[0].group, graph.children?.[0].name);
  const child = graph.children?.[0].children?.[0];
  assert.ok(child && typeof child === "object");
  assert.equal(outline[0].title, child.name);
  assert.equal(child.kind, "chapter");
  assert.equal(child.timestamp, 12);
});

test("missing translation does not create a second outline", () => {
  assert.deepEqual(translatedChapterEntries({outline: [{title: "Source"}]}), []);
});

test("saved English outline titles survive a legacy untranslated mindmap", () => {
  const source: AIKnowledge = {outline: [{title: "商业动态", source_outline_index: 1}], mindmap: {children: [{name: "商业动态"}]}};
  const translated = {outline: [{title: "Wrong"}, {title: "Business news", preview: "News preview"}], mindmap: source.mindmap} as EpisodeTranslationOutput;
  assert.deepEqual(translatedChapterEntries(source, translated), [{title: "Business news", preview: "News preview", group: undefined}]);
  assert.equal(translatedChapterEntries({...source, outline: [{title: "商业动态", source_outline_index: null}]}, translated)[0].title, "商业动态");
});

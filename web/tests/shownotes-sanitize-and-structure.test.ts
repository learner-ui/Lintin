import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
// @ts-expect-error Node type stripping needs the extension.
import { safeShownotesHref, safeShownotesImageSrc, sanitizeShownotesHtml, sanitizeShownotesToFragment } from "../app/dashboard/episodes/[id]/shownotes-sanitize.ts";
// @ts-expect-error Node type stripping needs the extension.
import { structureShownotesFragment, structureShownotesHtml } from "../app/dashboard/episodes/[id]/shownotes-structure.ts";

test("DOMPurify strips non-allowlisted tags, forbidden content, and unsafe attributes", () => {
  const input = [
    '<script>window.pwned = true</script>',
    '<style>body { display: none; }</style>',
    '<iframe src="https://evil.invalid">hidden</iframe>',
    '<svg onload="alert(1)"><script>bad()</script></svg>',
    '<object data="https://evil.invalid">obj</object>',
    '<embed src="https://evil.invalid">',
    '<math><mi>x</mi></math>',
    '<template><p>tpl</p></template>',
    '<p id="p1" class="x" style="color:red" data-x="1" aria-label="y" onclick="alert(1)">Hello <strong>world</strong> <em>now</em></p>',
  ].join("");

  const sanitized = sanitizeShownotesHtml(input);
  assert.equal(sanitized, "<p>Hello <strong>world</strong> <em>now</em></p>");
  assert.doesNotMatch(sanitized, /script|iframe|svg|style|object|embed|math|template|onclick|onload|data-x|aria-label|hidden/i);
});

test("safeShownotesHref allows only https, http, and mailto and unwraps unsafe links to plain text", () => {
  assert.equal(safeShownotesHref("https://example.com/path?a=1"), "https://example.com/path?a=1");
  assert.equal(safeShownotesHref("http://example.com"), "http://example.com");
  assert.equal(safeShownotesHref("mailto:host@example.com"), "mailto:host@example.com");
  assert.equal(safeShownotesHref("javascript:alert(1)"), null);
  assert.equal(safeShownotesHref("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(safeShownotesHref("vbscript:msgbox(1)"), null);
  assert.equal(safeShownotesHref("https://user:pass@example.com"), null);
  assert.equal(safeShownotesHref("https://example.com/a\nb"), null);

  const html = '<p><a href="javascript:alert(1)">危险链接</a> <a href="https://safe.example/item" style="color:red">安全链接</a> <a href="mailto:hi@example.com">联系</a></p>';
  const sanitized = sanitizeShownotesHtml(html);
  assert.equal(
    sanitized,
    '<p>危险链接 <a href="https://safe.example/item" target="_blank" rel="noreferrer noopener">安全链接</a> <a href="mailto:hi@example.com" target="_blank" rel="noreferrer noopener">联系</a></p>',
  );
});

test("safeShownotesImageSrc enforces https with imagev2.xmcdn.com upgrade and drops unsafe images", () => {
  assert.equal(
    safeShownotesImageSrc("http://imagev2.xmcdn.com/storages/source.png?size=large&v=2"),
    "https://imagev2.xmcdn.com/storages/source.png?size=large&v=2",
  );
  assert.equal(safeShownotesImageSrc("https://safe.example/kept.png"), "https://safe.example/kept.png");
  assert.equal(safeShownotesImageSrc("http://unknown.example/removed.png"), null);
  assert.equal(safeShownotesImageSrc("http://imagev2.xmcdn.com.evil.test/spoof.png"), null);
  assert.equal(safeShownotesImageSrc("http://user@imagev2.xmcdn.com/credentials.png"), null);
  assert.equal(safeShownotesImageSrc("http://imagev2.xmcdn.com:8080/wrong-port.png"), null);
  assert.equal(safeShownotesImageSrc("/relative.png"), null);
  assert.equal(safeShownotesImageSrc("data:image/png;base64,AAAA"), null);
  assert.equal(safeShownotesImageSrc("javascript:alert(1)"), null);

  const html = [
    '<img src="http://imagev2.xmcdn.com/a.png" alt="源图" onerror="alert(1)">',
    '<img src="https://cdn.example/b.png" alt="安全图" style="width:99px">',
    '<img src="http://unknown.example/c.png" alt="未知">',
    '<img src="javascript:alert(1)" alt="危险">',
  ].join("");
  const sanitized = sanitizeShownotesHtml(html);
  assert.equal(
    sanitized,
    '<img src="https://imagev2.xmcdn.com/a.png" alt="源图" loading="eager" decoding="async" referrerpolicy="no-referrer">'
      + '<img src="https://cdn.example/b.png" alt="安全图" loading="eager" decoding="async" referrerpolicy="no-referrer">',
  );
});

test("PUA sentinel text stays plain text and never creates extra anchor elements", () => {
  const rawInput = '<p>Intro. * First \uE000T0\uE001 marker. * Second <a href="https://example.com">link</a></p>';
  const sanitized = sanitizeShownotesHtml(rawInput);
  const output = structureShownotesHtml(sanitized);

  const domIn = new JSDOM(sanitized);
  const domOut = new JSDOM(output);
  const inputAnchors = domIn.window.document.querySelectorAll("a").length;
  const outputAnchors = domOut.window.document.querySelectorAll("a").length;
  const sentinelPreserved = (domOut.window.document.body.textContent ?? "").includes("\uE000T0\uE001");

  assert.equal(inputAnchors, 1);
  assert.equal(outputAnchors, 1);
  assert.equal(sentinelPreserved, true);
  assert.match(output, /<p>Intro\.<\/p><ul><li>First \uE000T0\uE001 marker\.<\/li><li>Second <a href="https:\/\/example\.com" target="_blank" rel="noreferrer noopener">link<\/a><\/li><\/ul>/);
});

test("sanitizeShownotesToFragment + structureShownotesFragment preserves collapsed bullets and timelines on DOM tree", () => {
  const collapsed = '<p>开场介绍。 * 第一条要点。 * 第二条 <a href="https://example.com">链接</a></p>';
  const sanitized = sanitizeShownotesToFragment(collapsed);
  assert.ok(sanitized);
  structureShownotesFragment(sanitized.fragment, sanitized.document);

  const container = sanitized.document.createElement("div");
  container.appendChild(sanitized.fragment);
  assert.equal(container.querySelectorAll("ul > li").length, 2);
  assert.equal(container.querySelectorAll("a").length, 1);
  assert.equal(container.querySelector("a")?.getAttribute("rel"), "noreferrer noopener");
});

test("source guardrails: zero dangerouslySetInnerHTML, zero Range.extractContents, zero PUA sentinels", () => {
  const shownotesSource = readFileSync(new URL("../app/dashboard/episodes/[id]/episode-shownotes.tsx", import.meta.url), "utf8");
  const timestampsSource = readFileSync(new URL("../app/dashboard/episodes/[id]/shownotes-timestamps.ts", import.meta.url), "utf8");
  const structureSource = readFileSync(new URL("../app/dashboard/episodes/[id]/shownotes-structure.ts", import.meta.url), "utf8");

  assert.doesNotMatch(shownotesSource, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(timestampsSource, /extractContents|insertNode|createRange/);
  assert.doesNotMatch(structureSource, /\\uE000|\\uE001|\uE000|\uE001|protectInlineElements/);
});

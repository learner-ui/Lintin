import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// Reference observation uses the repository's approved MCP route, never direct CDP.
const root = resolve(import.meta.dirname, "../../..");
const output = resolve(root, "experiments/ui-reference-lab/artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-translation-styles`);
mkdirSync(output, { recursive: true });
function call(tool, args) {
  return execFileSync("mcporter", ["--config", `${root}/config/mcporter.json`, "call", `chrome-devtools.${tool}`, "--args", JSON.stringify(args)], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
}
function measure() {
  const seen = new Set();
  return [...document.querySelectorAll('[class*="translation"], [class*="is-translation"]')].filter(e => {
    const rect = e.getBoundingClientRect();
    const key = e.tagName + ":" + e.className + ":" + e.parentElement.className;
    if (!rect.width || !rect.height || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 36).map(e => {
    const css = getComputedStyle(e), rect = e.getBoundingClientRect();
    const prev = e.previousElementSibling?.getBoundingClientRect();
    return {
      tag: e.tagName, className: e.className, parent: e.parentElement.className,
      rect: [rect.x, rect.y, rect.width, rect.height],
      font: [css.fontSize, css.lineHeight, css.fontWeight],
      color: css.color, border: css.borderLeft, radius: css.borderRadius,
      space: [css.margin, css.padding], display: css.display, marker: css.listStyleType,
      previousGap: prev ? rect.top - prev.bottom : null,
    };
  });
}
const tabs = [["summary", "Summary", "摘要"], ["keywords", "Keywords", "关键词"], ["highlights", "Highlights", "高亮"], ["mindmap", "Mindmap", "思维导图"]];
const [referenceId, localId] = process.argv.slice(2).map(Number);
if (!referenceId || !localId) throw new Error("Pass freshly listed reference and local page IDs");
const widths = process.argv[4] === "desktop" ? [[1024,900],[1440,1000]] : [[320,720],[390,844],[768,900],[1024,900],[1440,1000]];
for (const [pageId, side] of [[referenceId, "reference"], [localId, "local"]]) {
 for (const [width, height] of widths) {
  call("emulate", { pageId, viewport: `${width}x${height}x1${width < 900 ? ",mobile,touch" : ""}` });
  for (const [key, english, chinese] of tabs) {
    const label = side === "reference" ? english : chinese;
    const snapshot = call("take_snapshot", { pageId });
    const line = snapshot.split("\n").find(line => line.includes(`tab "${label}"`));
    const uid = line?.match(/uid=(\S+)/)?.[1];
    if (!uid) throw new Error(`Tab unavailable: ${side} ${label}`);
    call("click", { pageId, uid });
    const state = call("evaluate_script", { pageId, function: `() => [...document.querySelectorAll('[role="tab"]')].some(e=>e.textContent===${JSON.stringify(label)}&&e.getAttribute('aria-selected')==='true')` });
    if (!state.includes("true")) throw new Error(`Tab did not activate: ${label}`);
    writeFileSync(`${output}/${side}-${width}-${key}.txt`, call("evaluate_script", { pageId, function: measure.toString() }));
    call("take_screenshot", { pageId, filePath: `${output}/${side}-${width}-${key}.png` });
  }
 }
}
console.log(output);

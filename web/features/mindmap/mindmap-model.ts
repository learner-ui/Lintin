export type PodcastMindmapData = {
  name?: string;
  children?: PodcastMindmapNode[];
};

export type PodcastMindmapNode = {
  name: string;
  kind?: "group" | "chapter";
  timestamp?: number | null;
  children?: PodcastMindmapChild[];
};

export type PodcastMindmapChild = string | PodcastMindmapNode;

export type PodcastMindmapOutlineItem = {
  title: string;
  start_seconds?: number | null;
  timestamp?: number | null;
  preview?: string;
};

export type MarkmapPureNode = {
  content: string;
  payload?: Record<string, unknown> & { fold?: number };
  children: MarkmapPureNode[];
};

export type MindmapTimeFormatter = (value?: number | null) => string;

/** The reference renderer uses this muted Category10-like palette. Keep it
 * data-driven so authored content can grow without page-specific colors. */
export const graphCategory10 = [
  "#3b76af", "#ef8636", "#59bbcc", "#3b76af", "#c53a32",
  "#d57fbf", "#58a957", "#9467bd", "#8c564b", "#bcbd22",
];
export const graphRootColor = graphCategory10[0];
export const graphBranchColors = graphCategory10.slice(1);
const graphLeafColorsByBranch = [
  [graphCategory10[6], graphCategory10[8], graphCategory10[9], graphCategory10[6], graphCategory10[7], "#7f7f7f"],
  [graphCategory10[3], graphCategory10[6], graphCategory10[7], graphCategory10[5], graphCategory10[9]],
  [graphCategory10[1], graphCategory10[4], graphCategory10[5], graphCategory10[2], graphCategory10[6]],
];
export const outlineBranchColors = ["#c026d3", "#7c3aed", "#2563eb", "#0891b2", "#059669", "#65a30d", "#d97706", "#db2777"];

export function mindmapTimeLabel(value?: number | null): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--:--";
  const seconds = Math.max(0, Math.round(value));
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function toMarkmapData(
  mindmap: PodcastMindmapData,
  formatTime: MindmapTimeFormatter,
  expanded = true,
  translationOnly = false,
): MarkmapPureNode {
  return {
    content: markmapContent(mindmap.name || "思维导图", null, 0, translationOnly, formatTime, Boolean(mindmap.children?.length)),
    payload: { branchColor: graphRootColor, fold: 0 },
    children: (mindmap.children || []).map((node, index) => toMarkmapNode(
      node,
      graphBranchColors[index % graphBranchColors.length],
      index,
      formatTime,
      0,
      expanded,
      translationOnly,
    )),
  };
}

export function toMarkmapNode(
  node: PodcastMindmapNode,
  color: string,
  paletteIndex: number,
  formatTime: MindmapTimeFormatter,
  depth = 0,
  expanded = true,
  translationOnly = false,
  contentDepth = depth,
): MarkmapPureNode {
  const timestamp = finiteTimestamp(node.timestamp);
  const hasChildren = Boolean(node.children?.length);
  return {
    // Parts and chapters can locate the transcript; deeper fact timestamps
    // remain metadata, not extra playback or navigation controls.
    content: markmapContent(node.name, depth === 0 || node.kind === "chapter" ? timestamp : null, depth + 1, translationOnly, formatTime, hasChildren),
    payload: {
      timestamp,
      branchColor: color,
      // Fold authored descendants without adding transcript quotes.
      // `fold` is a markmap flag, not a depth:
      // `1` hides a node's children and `2` is markmap's sentinel for "never
      // auto-fold", which is how the fully expanded state is expressed. The
      // view component toggles between both states by rebuilding through this
      // same projection, so this is the only place fold values are decided.
      fold: expanded ? (hasChildren && contentDepth >= 1 ? 1 : 0) : 2,
    },
    children: (node.children || []).map((child, index) => {
      const childNode = normalizeMindmapChild(child);
      const childColor = depth === 0
        ? graphLeafColorsByBranch[paletteIndex % graphLeafColorsByBranch.length][index % graphLeafColorsByBranch[paletteIndex % graphLeafColorsByBranch.length].length]
        : color;
      return toMarkmapNode(
        childNode,
        childColor,
        paletteIndex,
        formatTime,
        depth + 1,
        expanded,
        translationOnly,
        contentDepth + (node.kind === "group" ? 0 : 1),
      );
    }),
  };
}

function markmapContent(
  name: string,
  timestamp: number | null,
  depth: number,
  translationOnly: boolean,
  formatTime: MindmapTimeFormatter,
  expandable: boolean,
): string {
  const lines = name.split("\n").map((line) => line.trim()).filter(Boolean);
  const timeLabel = timestamp == null ? "" : escapeHtml(formatTime(timestamp));
  const time = timestamp == null ? "" : `<button type="button" class="mindmap-node-time" data-locate-seconds="${timestamp}" aria-label="Locate transcript at ${timeLabel}">${timeLabel}<svg class="mindmap-node-time-icon" aria-hidden="true" width="20" height="20" viewBox="0 0 20 20"><g fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="10" cy="10" r="6.25"/><path d="M0 10h6m8 0h6M10 0v6m0 8v6"/></g></svg></button>`;
  const copy = lines.map((line, index) => `<span class="mindmap-node-line${index || translationOnly ? " is-translation" : ""}">${escapeHtml(line)}</span>`).join("");
  return `<span class="mindmap-node-copy" data-depth="${depth}" data-timed="${timestamp == null ? "false" : "true"}" data-expandable="${expandable ? "true" : "false"}">${time}${copy}</span>`;
}

export function toMarkdown(
  mindmap: PodcastMindmapData,
  fallbackName: string,
  formatTime: MindmapTimeFormatter,
): string {
  const nodes = mindmap.children || [];
  return [`# ${mindmap.name || fallbackName}`, ...nodes.flatMap((node) => [`\n## ${formatTime(node.timestamp)} ${node.name}`, ...markdownChildren(node.children || [], 0)])].join("\n");
}

function markdownChildren(children: PodcastMindmapChild[], depth: number): string[] {
  return children.flatMap((child) => {
    const node = normalizeMindmapChild(child);
    return [`${"  ".repeat(depth)}- ${node.name}`, ...markdownChildren(node.children || [], depth + 1)];
  });
}

export function normalizeMindmapChild(child: PodcastMindmapChild): PodcastMindmapNode {
  return typeof child === "string" ? { name: child } : child;
}

/**
 * Podwise shows each chapter and its direct topics in Outline,
 * while every expandable direct child or deeper descendant starts collapsed.
 * Keeping this projection pure makes the default state testable without
 * mounting the page or changing the source AI artifact.
 */
export function defaultCollapsedMindmapKeys(
  nodes: PodcastMindmapChild[],
  path = "",
  depth = 0,
): Set<string> {
  const keys = new Set<string>();
  nodes.forEach((child, index) => {
    const node = normalizeMindmapChild(child);
    const key = path
      ? `${path}/${index}:${node.timestamp ?? ""}:${node.name}`
      : `${index}:${node.timestamp ?? ""}:${node.name}`;
    // Parts are containers, not a content level. Keep chapters open beneath
    // them too; topic children (facts) are the first collapsed content layer.
    if (depth >= 1 && node.children?.length) keys.add(key);
    if (node.children?.length) {
      const childDepth = depth + (node.kind === "group" ? 0 : 1);
      for (const nested of defaultCollapsedMindmapKeys(node.children, key, childDepth)) keys.add(nested);
    }
  });
  return keys;
}


export function finiteTimestamp(value?: number | null): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function compactRootTitle(value?: string): string {
  const title = value?.trim() || "思维导图";
  return title.split("\n").map((line) => {
    const compact = line.trim();
    return compact.length > 18 ? `${compact.slice(0, 18)}...` : compact;
  }).filter(Boolean).join("\n");
}

export function clampScale(value: number): number {
  return Math.min(1.7, Math.max(0.3, Number.isFinite(value) ? value : 1));
}

export function safeFilename(value?: string): string {
  return (value || "podcast-mindmap").replace(/[\\/:*?"<>|]/g, "-").slice(0, 80);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] || character);
}

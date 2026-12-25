"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Crosshair, Download, ListTree, Maximize, Minimize, Workflow } from "lucide-react";
import type { Markmap as MarkmapInstance } from "markmap-view";
import type { TranscriptEvidenceSentence } from "../lib/transcript-evidence";
import {
  clampScale,
  compactRootTitle,
  defaultCollapsedMindmapKeys,
  finiteTimestamp,
  mindmapTimeLabel,
  normalizeMindmapChild,
  outlineBranchColors,
  safeFilename,
  toMarkdown,
  toMarkmapData,
  type PodcastMindmapChild,
  type PodcastMindmapData,
  type PodcastMindmapOutlineItem,
} from "../features/mindmap/mindmap-model";
import { resolveInitialMindmapView, writeMindmapViewPreference } from "../features/mindmap/mindmap-view-preference";
import { syncMindmapTimestampTargets } from "../features/mindmap/mindmap-pointer-targets";
import { useLanguage } from "./LanguageProvider";

export type { PodcastMindmapData, PodcastMindmapOutlineItem } from "../features/mindmap/mindmap-model";
type ViewMode = "graph" | "outline";
type TranslationMode = "hidden" | "bilingual" | "translation_only";

export function PodcastMindmap({ mindmap, translationMode = "hidden", episodeTitle, locate, onDownload = downloadBlob }: { mindmap: PodcastMindmapData; outline?: PodcastMindmapOutlineItem[]; transcriptSentences?: TranscriptEvidenceSentence[]; translationMode?: TranslationMode; episodeTitle?: string; onDownload?: (blob: Blob, filename: string) => void; locate: (value?: number | null, anchor?: HTMLElement | null) => void }) {
  const { text } = useLanguage();
  // The Graph/Outline choice is remembered globally (see
  // mindmap-view-preference.ts); the responsive default only applies when the
  // user has never chosen. This component mounts client-side after the detail
  // loads, so reading storage in the initializer cannot cause a hydration split.
  const [mode, setMode] = useState<ViewMode>(() => resolveInitialMindmapView(
    typeof window !== "undefined" ? window.localStorage : null,
    typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches,
  ));
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [graphExpanded, setGraphExpanded] = useState(false);
  const [ready, setReady] = useState(false);
  const [graphFitReady, setGraphFitReady] = useState(false);
  const [renderError, setRenderError] = useState("");
  const sectionRef = useRef<HTMLElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const fullscreenButtonRef = useRef<HTMLButtonElement>(null);
  const instanceRef = useRef<MarkmapInstance | null>(null);
  const graphExpandedRef = useRef(false);
  const hasFittedRef = useRef(false);
  const locateRef = useRef(locate);
  const textRef = useRef(text);
  const displayMindmap = useMemo(() => ({
    ...mindmap, name: compactRootTitle(episodeTitle || mindmap.name),
  }), [episodeTitle, mindmap]);
  const nodes = useMemo(() => displayMindmap.children || [], [displayMindmap]);
  const signature = useMemo(() => JSON.stringify(displayMindmap), [displayMindmap]);
  const displayMindmapRef = useRef(displayMindmap);

  const locateTranscript = useCallback((seconds?: number | null, anchor?: HTMLElement | null) => {
    setFullscreen(false);
    locate(seconds, anchor);
  }, [locate]);
  useEffect(() => { locateRef.current = locateTranscript; }, [locateTranscript]);
  useEffect(() => { textRef.current = text; }, [text]);
  useEffect(() => { displayMindmapRef.current = displayMindmap; }, [displayMindmap]);

  const syncGraphZoom = useCallback(() => {
    const scale = svgRef.current ? readMarkmapScale(svgRef.current) : null;
    if (scale != null) setZoom(clampScale(scale));
  }, []);

  const fitGraph = useCallback(() => {
    const instance = instanceRef.current;
    if (!instance) return;
    void instance.fit().then(syncGraphZoom);
  }, [syncGraphZoom]);

  useEffect(() => {
    // Do not ask Markmap to measure a display:none SVG. Mobile starts in the
    // Outline view, so defer graph creation until the Graph pane owns a real
    // border-box; otherwise foreignObject text dimensions are recorded as 0
    // and the later fit pass cannot recover them reliably.
    // `mode` gates creation AND teardown on purpose. Measured with real pointer
    // clicks on the reference: while Outline is shown `svg.markmap` is gone
    // from the DOM, and switching back mounts a fresh SVG that replays the
    // ~500ms grow-from-top-left reveal (t=47ms scale 1.00002 -> t=555ms fitted).
    // Leaving the Mindmap tab behaves the same way. Fullscreen is the one
    // transition that keeps the instance (see the fullscreen effect below).
    if (!svgRef.current || !nodes.length || mode !== "graph") return;
    const svg = svgRef.current;
    let disposed = false;
    let instance: MarkmapInstance | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let interactionObserver: MutationObserver | null = null;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    let syncTimer: ReturnType<typeof setTimeout> | null = null;

    setReady(false);
    setGraphFitReady(false);
    setRenderError("");
    hasFittedRef.current = false;
    svg.replaceChildren();

    const syncZoom = () => {
      const scale = readMarkmapScale(svg);
      if (scale != null) setZoom(clampScale(scale));
    };
    const scheduleSyncZoom = () => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(syncZoom, 80);
    };
    const locateTimedNode = (event: Event) => {
      const target = event.target as Element | null;
      const control = target?.closest<HTMLElement>("[data-locate-seconds]");
      if (!control) return;
      const timestamp = Number(control.dataset.locateSeconds);
      if (!Number.isFinite(timestamp) || timestamp < 0) return;
      event.preventDefault();
      event.stopPropagation();
      locateRef.current(timestamp, control);
    };
    const stopPanningVisual = () => svg.classList.remove("is-panning");
    const startPanningVisual = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const target = event.target as Element | null;
      if (target?.closest(".mindmap-node-line, .mindmap-node-time, .markmap-node > circle")) return;
      svg.classList.add("is-panning");
    };

    void import("markmap-view").then(async ({ Markmap }) => {
      if (disposed) return;
      instance = Markmap.create(svg, {
        autoFit: false,
        // Measured from the reference's first render: the diagram enters at
        // translate(1.2,3.5) scale(1.0004) and eases to translate(31.1,203)
        // scale(1.096), spanning ~540ms. markmap uses this single option for
        // both the fit transition and node fold/unfold, so the reveal timing
        // and the expand/collapse timing move together exactly as they do
        // upstream. Reduced motion still disables it entirely.
        duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 500,
        embedGlobalCSS: true,
        fitRatio: 0.885,
        initialExpandLevel: -1,
        maxInitialScale: 1.08,
        maxWidth: 620,
        nodeMinHeight: 16,
        // Markmap positions the 6px node circle at the content rect's right
        // edge. Its default 8px inset leaves 2px between the foreignObject
        // and the circle; the former 2px inset let the circle overlap copy.
        paddingX: 8,
        pan: true,
        scrollForPan: true,
        // The reference leaves a broad horizontal gap between each hierarchy
        // tier; 120 reproduces the measured branch-node span at desktop while
        // remaining contained by Markmap's fit pass on narrow canvases.
        spacingHorizontal: 120,
        spacingVertical: 2,
        toggleRecursively: false,
        zoom: true,
        color: (node) => String(node.payload?.branchColor || "#3b76af"),
        // The layout callback receives the flextree depth (root=2 for the
        // rendered graph); map that to Podwise's observed 4/2/1.5 tiers.
        lineWidth: (node) => node.state.depth === 2 ? 4 : node.state.depth === 3 ? 2 : 1.5,
        style: markmapStyle,
      });
      // d3-zoom consumes touchstart/touchend and suppresses the browser click.
      // Timestamp buttons own their taps (including the inline SVG crosshair).
      const canvasGesture = instance.zoom.filter();
      instance.zoom.filter(function (this: SVGSVGElement, event: Event) {
        const target = event.target as Element | null;
        return !target?.closest?.("[data-locate-seconds], .mindmap-node-hit-target")
          && canvasGesture.call(this, event);
      });
      instanceRef.current = instance;
      await instance.setData(graphDataFor(displayMindmapRef.current, mindmapTimeLabel, translationMode === "translation_only", graphExpandedRef.current));
      if (disposed) return;
      syncGraphInteractionSemantics(svg);
      interactionObserver = new MutationObserver((records) => {
        // D3 animates node positions after folding. Keep the separate pointer
        // layer at those live positions; stale targets move on touchstart and
        // cause the browser to send the following click to the canvas instead.
        // Ignore our own hit-layer writes to avoid an observer feedback loop.
        if (records.some(({ target }) => target instanceof Element && !target.closest(".mindmap-node-hit-layer"))) {
          syncGraphInteractionSemantics(svg);
        }
      });
      interactionObserver.observe(svg, { attributes: true, attributeFilter: ["class", "transform", "cx", "cy", "r"], childList: true, subtree: true });
      const initialRect = svg.getBoundingClientRect();
      if (initialRect.width > 0 && initialRect.height > 0) {
        // Markmap measures foreignObject content asynchronously. Wait for
        // those rects to settle before fitting, otherwise mobile can expose a
        // temporary maxInitialScale with only the node circles visible.
        // Settle twice WITHOUT fitting, then fit exactly once: fit() animates
        // the zoom transform, so the old fit/settle/fit pair spent the first
        // transition and snapped the second. Sampling the reference's first
        // render shows the diagram entering at translate(1.2,3.5) scale(1.0004)
        // and easing to translate(31.1,203) scale(1.096) over ~540ms — the
        // "grows out of the top-left corner" reveal. One animated fit from the
        // untouched initial transform reproduces it.
        await waitForMarkmapLayout(svg);
        await waitForMarkmapLayout(svg);
        // Leaving Graph mid-setup detaches the SVG; waitForMarkmapLayout then
        // times out and a late fit() makes d3-zoom read an unresolvable
        // relative SVG length (uncaught NotSupportedError).
        if (disposed) return;
        await instance.fit();
      } else {
        await instance.fit();
      }
      if (disposed) return;
      syncGraphInteractionSemantics(svg);
      syncZoom();
      setReady(true);
      if (svg.getBoundingClientRect().width > 0 && svg.getBoundingClientRect().height > 0) {
        hasFittedRef.current = true;
        setGraphFitReady(true);
      }
      svg.addEventListener("click", locateTimedNode);
      svg.addEventListener("pointerdown", startPanningVisual);
      svg.addEventListener("wheel", scheduleSyncZoom, { passive: true });
      svg.addEventListener("pointerup", scheduleSyncZoom);
      window.addEventListener("pointerup", stopPanningVisual);
      window.addEventListener("pointercancel", stopPanningVisual);
      // The reference does not re-fit when the canvas resizes: entering and
      // leaving fullscreen moves it between 1216x440 and 1440x836 while the
      // transform stays byte-identical. So this observer only recovers a graph
      // that has never been fitted at a real size (the hidden-pane case), and
      // never moves an already-fitted diagram.
      resizeObserver = new ResizeObserver(() => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          if (!instance || disposed || hasFittedRef.current) return;
          const rect = svg.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          void instance.fit().then(syncZoom);
        }, 100);
      });
      resizeObserver.observe(svg);
    }).catch((error: unknown) => {
      if (disposed) return;
      setRenderError(error instanceof Error ? error.message : textRef.current("导图加载失败", "Mind map failed to load"));
      setReady(true);
    });

    return () => {
      disposed = true;
      if (resizeTimer) clearTimeout(resizeTimer);
      if (syncTimer) clearTimeout(syncTimer);
      resizeObserver?.disconnect();
      interactionObserver?.disconnect();
      svg.removeEventListener("click", locateTimedNode);
      svg.removeEventListener("pointerdown", startPanningVisual);
      svg.removeEventListener("wheel", scheduleSyncZoom);
      svg.removeEventListener("pointerup", scheduleSyncZoom);
      window.removeEventListener("pointerup", stopPanningVisual);
      window.removeEventListener("pointercancel", stopPanningVisual);
      instance?.destroy();
      if (instanceRef.current === instance) instanceRef.current = null;
      svg.replaceChildren();
    };
  }, [mode, nodes.length, signature, translationMode]);

  useEffect(() => {
    if (!fullscreen) return;
    const section = sectionRef.current;
    const fullscreenButton = fullscreenButtonRef.current;
    const previousOverflow = document.body.style.overflow;
    const hadFullscreenClass = document.body.classList.contains("mindmap-fullscreen-open");
    document.body.style.overflow = "hidden";
    document.body.classList.add("mindmap-fullscreen-open");
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setFullscreen(false); };
    window.addEventListener("keydown", close);
    // Deliberately no fit on enter or exit. Sampling the reference across a
    // fullscreen round trip shows the canvas going 1216x440 -> 1440x836 -> back
    // while `transform` stays exactly "translate(24.4,212) scale(0.8585...)"
    // and `getAnimations()` stays 0: the diagram simply does not move. Fitting
    // here was the source of the visible jump on both transitions.
    return () => {
      window.removeEventListener("keydown", close);
      document.body.style.overflow = previousOverflow;
      if (!hadFullscreenClass) document.body.classList.remove("mindmap-fullscreen-open");
      requestAnimationFrame(() => {
        if (!section?.isConnected) return;
        fullscreenButton?.focus({ preventScroll: true });
      });
    };
  }, [fullscreen]);

  // Defensive recovery for a newly mounted Graph whose outer workspace has
  // not acquired a real border-box yet. Normal Outline mode does not mount an
  // SVG; the bounded RAF loop covers only transient layout/import timing.
  useEffect(() => {
    if (mode !== "graph" || !ready || graphFitReady) return;
    let cancelled = false;
    let frame = 0;
    let attempts = 0;
    let paints = 0;
    let refreshingHiddenLayout = false;
    const fitWhenVisible = () => {
      if (cancelled) return;
      const svg = svgRef.current;
      const instance = instanceRef.current;
      const rect = svg?.getBoundingClientRect();
      if (instance && svg && rect && rect.width > 0 && rect.height > 0) {
        paints += 1;
        if (paints < 2) {
          frame = requestAnimationFrame(fitWhenVisible);
          return;
        }
        void (async () => {
          const foreign = [...svg.querySelectorAll(".markmap-foreign")];
          const hasUnmeasuredForeignObject = foreign.length > 0 && foreign.some((element) => {
            const value = element.getBoundingClientRect();
            return value.width <= 0 || value.height <= 0;
          });
          // If the first data join observed zero-width foreignObjects during a
          // transient outer-layout frame, re-run it once the SVG owns a real
          // border-box so the browser measures text before fit.
          if (hasUnmeasuredForeignObject && !refreshingHiddenLayout) {
            refreshingHiddenLayout = true;
            await instance.setData(graphDataFor(displayMindmapRef.current, mindmapTimeLabel, translationMode === "translation_only", graphExpandedRef.current));
            refreshingHiddenLayout = false;
          }
          // Same detach race as the initial fit: never fit an unmounted graph.
          await waitForMarkmapLayout(svg);
          if (cancelled || !svg.isConnected) return;
          await instance.fit();
          await waitForMarkmapLayout(svg);
          if (cancelled || !svg.isConnected) return;
          await instance.fit();
          if (cancelled) return;
          syncGraphZoom();
          setGraphFitReady(true);
        })();
        return;
      }
      paints = 0;
      if (attempts < 30) {
        attempts += 1;
        frame = requestAnimationFrame(fitWhenVisible);
      }
    };
    frame = requestAnimationFrame(() => {
      if (cancelled) return;
      setGraphFitReady(false);
      fitWhenVisible();
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [mode, ready, graphFitReady, syncGraphZoom, translationMode]);

  function setGraphScale(value: number) {
    const next = clampScale(value);
    const current = readMarkmapScale(svgRef.current);
    if (!instanceRef.current || current == null) return;
    void instanceRef.current.rescale(next / current).then(syncGraphZoom);
    setZoom(next);
  }

  function selectMode(nextMode: ViewMode) {
    if (nextMode === mode) return;
    // Do not clear graphFitReady here: the graph effect resets both gates when
    // it recreates the instance. Clearing early let the visible-refit fallback
    // fire on the stale `ready` in the same commit and issue a second fit()
    // that restarted the reveal mid-flight.
    writeMindmapViewPreference(window.localStorage, nextMode);
    setMode(nextMode);
  }

  function toggleGraphExpansion() {
    const instance = instanceRef.current;
    if (!instance) return;
    const nextExpanded = !graphExpanded;
    graphExpandedRef.current = nextExpanded;
    setGraphExpanded(nextExpanded);
    // Rebuild through the same projection the graph was created with, so
    // "collapse" lands exactly on the initial view instead of inventing a
    // second fold rule. markmap-view treats `payload.fold` as a flag, not a
    // depth: only `fold: 1` hides children and `fold: 2` is the sentinel for
    // "never auto-fold", which is what `toMarkmapData` writes for the fully
    // expanded state. renderData() cannot be used here because it re-renders
    // the instance's own state.data and ignores a detached root object.
    void instance
      .setData(graphDataFor(displayMindmapRef.current, mindmapTimeLabel, translationMode === "translation_only", nextExpanded))
      .then(() => instance.fit())
      .then(syncGraphZoom);
  }

  function downloadMindmap() {
    if (mode === "graph" && instanceRef.current) {
      try {
        const source = svgRef.current;
        if (!source) throw new Error("Mind map SVG is unavailable");
        const clone = source.cloneNode(true) as SVGSVGElement;
        clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
        clone.setAttribute("width", String(source.clientWidth));
        clone.setAttribute("height", String(source.clientHeight));
        onDownload(new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" }), `${safeFilename(displayMindmap.name)}.svg`);
        return;
      } catch {
        // Fall back to the portable Markdown representation below.
      }
    }
    onDownload(new Blob([toMarkdown(displayMindmap, text("思维导图", "Mind map"), mindmapTimeLabel)], { type: "text/markdown;charset=utf-8" }), `${safeFilename(displayMindmap.name)}.md`);
  }

  if (!nodes.length) return <section className="mindmap mindmap-empty"><strong>{text("尚无思维导图数据", "No mind map data yet")}</strong><p>{text("生成整集摘要后会在这里显示主题与子节点。", "Generate a whole-episode summary to see its topics and child nodes here.")}</p></section>;

  return <section ref={sectionRef} data-view={mode} className={fullscreen ? "mindmap podcast-mindmap mindmap-fullscreen" : "mindmap podcast-mindmap"}>
    <div className="mindmap-toolbar">
      <div className="mindmap-toolbar-leading">
        <div className="mindmap-view-switch" role="tablist" aria-label={text("思维导图视图", "Mind map view")}>
          <button type="button" role="tab" aria-selected={mode === "outline"} data-state={mode === "outline" ? "active" : "inactive"} className={mode === "outline" ? "active" : ""} onClick={() => selectMode("outline")} aria-label={text("树状大纲", "Tree outline")} title={text("树状大纲", "Tree outline")}><ListTree aria-hidden="true" /></button>
          <button type="button" role="tab" aria-selected={mode === "graph"} data-state={mode === "graph" ? "active" : "inactive"} className={mode === "graph" ? "active" : ""} onClick={() => selectMode("graph")} aria-label={text("图形导图", "Graph mind map")} title={text("图形导图", "Graph mind map")}><Workflow aria-hidden="true" /></button>
        </div>
        <button className="mindmap-download" type="button" onClick={downloadMindmap} aria-label={text("下载思维导图", "Download mind map")} title={text("下载思维导图", "Download mind map")}><Download aria-hidden="true" /></button>
      </div>
      {mode === "graph" ? <div className="mindmap-toolbar-trailing">
        <div className="mindmap-graph-controls ui-glass-control" role="group" aria-label={text("缩放控制", "Zoom controls")} data-zoom={zoom.toFixed(2)}>
          <button className="mindmap-zoom-in" type="button" onClick={() => setGraphScale(zoom + 0.1)} aria-label={text("放大", "Zoom in")} title={text("放大", "Zoom in")}><MarkmapToolbarIcon kind="plus" /></button>
          <button className="mindmap-zoom-out" type="button" onClick={() => setGraphScale(zoom - 0.1)} aria-label={text("缩小", "Zoom out")} title={text("缩小", "Zoom out")}><MarkmapToolbarIcon kind="minus" /></button>
          <button className="mindmap-fit" type="button" onClick={fitGraph} aria-label={text("适应画布", "Fit window size")} title={text("适应画布", "Fit window size")}><MarkmapToolbarIcon kind="fit" /></button>
          <button className="mindmap-toggle-recursive" type="button" onClick={toggleGraphExpansion} aria-pressed={graphExpanded} aria-label={graphExpanded ? text("收起所有节点", "Collapse recursively") : text("展开所有节点", "Expand recursively")} title={graphExpanded ? text("收起所有节点", "Collapse recursively") : text("展开所有节点", "Expand recursively")}>
            <MarkmapToolbarIcon kind="recursive" />
          </button>
        </div>
        <button ref={fullscreenButtonRef} className="mindmap-fullscreen-toggle ui-glass-control" type="button" onClick={() => setFullscreen((value) => !value)} aria-label={fullscreen ? text("退出全屏", "Exit fullscreen") : text("全屏", "Fullscreen")} title={fullscreen ? text("退出全屏", "Exit fullscreen") : text("全屏", "Fullscreen")}>
          {fullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
        </button>
      </div> : null}
    </div>

    {mode === "graph" ? <div className="podcast-mindmap-stage">
      {/* No "drawing" copy: the reference shows an empty canvas for ~470ms and
        * then reveals the diagram with the fit transition below. `aria-busy` on
        * the SVG already carries the state for assistive technology. */}
      {renderError ? <div className="mindmap-loading mindmap-error">{renderError}</div> : null}
      {/* The SVG is unmounted, not hidden, while Outline is shown (the reference
        * has no svg.markmap in the DOM there either). d3-zoom stores the current
        * transform on the SVG node itself (`__zoom`), and neither destroy() nor
        * replaceChildren() clears it: reusing the node made the next fit()
        * interpolate from the final transform to itself, so the reveal never
        * played on Outline -> Graph. A fresh node starts from identity. */}
      <svg ref={svgRef} className="podcast-mindmap-graph" aria-label={text("可拖动的播客思维导图", "Draggable podcast mind map")} aria-busy={!ready || !graphFitReady} />
      <p className="mindmap-hint" id="mindmap-interaction-hint">{text("拖动画布浏览 · 点击时间定位图标打开逐字稿", "Drag to explore · use a timestamp locate control to open the transcript")}</p>
    </div> : null}
    {mode === "outline" ? <MindmapOutline key={signature} mindmap={displayMindmap} locate={locateTranscript} /> : null}
  </section>;
}

function MindmapOutline({ mindmap, locate }: { mindmap: PodcastMindmapData; locate: (value?: number | null, anchor?: HTMLElement | null) => void }) {
  const { text } = useLanguage();
  const [collapsed, setCollapsed] = useState<Set<string>>(() => defaultCollapsedMindmapKeys(mindmap.children || []));
  const nodes = mindmap.children || [];

  function toggleNode(key: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return <div className="podcast-mindmap-outline">
    <ol>{nodes.map((node, index) => {
      const color = outlineBranchColors[index % outlineBranchColors.length];
      const key = `${index}:${node.timestamp ?? ""}:${node.name}`;
      const hasChildren = Boolean(node.children?.length);
      const isCollapsed = collapsed.has(key);
      return <li key={key} className={isCollapsed ? "collapsed" : ""} style={{ "--branch-color": color } as CSSProperties}>
        <div className={`mindmap-outline-row${hasChildren ? " is-interactive" : ""}`}>
          <div className="mindmap-outline-marker-column">
            <span className="mindmap-outline-marker-spacer" aria-hidden="true" />
            {hasChildren ? <button
              type="button"
              className="mindmap-outline-toggle mindmap-outline-marker"
              aria-expanded={!isCollapsed}
              aria-label={isCollapsed ? text(`展开“${node.name}”`, `Expand “${node.name}”`) : text(`收起“${node.name}”`, `Collapse “${node.name}”`)}
              onClick={() => toggleNode(key)}
            /> : <span className="mindmap-outline-marker" aria-hidden="true" />}
          </div>
          <div className="mindmap-outline-topic">
            <MindmapTimestamp timestamp={node.timestamp} locate={locate} />
            {hasChildren ? <button
              type="button"
              className="mindmap-outline-node-label mindmap-outline-top-label"
              aria-expanded={!isCollapsed}
              onClick={() => toggleNode(key)}
            ><span className="mindmap-outline-title">{mindmapLines(node.name)}</span></button> : <span className="mindmap-outline-node-label mindmap-outline-top-label"><span className="mindmap-outline-title">{mindmapLines(node.name)}</span></span>}
          </div>
        </div>
        {hasChildren && !isCollapsed ? <MindmapBranches
          nodes={node.children || []}
          sectionIndex={index}
          locate={locate}
          collapsed={collapsed}
          toggleNode={toggleNode}
          text={text}
          path={key}
        /> : null}
      </li>;
    })}</ol>
  </div>;
}

function MindmapBranches({ nodes, sectionIndex, locate, collapsed, toggleNode, text, path, depth = 0, parentColor }: { nodes: PodcastMindmapChild[]; sectionIndex: number; locate: (value?: number | null, anchor?: HTMLElement | null) => void; collapsed: Set<string>; toggleNode: (key: string) => void; text: (zh: string, en: string) => string; path: string; depth?: number; parentColor?: string }) {
  const colors = nodes.map((_, index) => depth === 0 ? outlineBranchColors[(sectionIndex * 2 + index) % outlineBranchColors.length] : (parentColor || outlineBranchColors[sectionIndex % outlineBranchColors.length]));

  return <ul className="mindmap-outline-branches" data-depth={depth}>
    {nodes.map((child, index) => {
      const node = normalizeMindmapChild(child);
      const color = colors[index];
      const hasChildren = Boolean(node.children?.length);
      const key = `${path}/${index}:${node.timestamp ?? ""}:${node.name}`;
      const isCollapsed = collapsed.has(key);
      return <li
        key={key}
        className={[hasChildren ? "has-children" : "", isCollapsed ? "is-collapsed" : ""].filter(Boolean).join(" ")}
        style={{ "--node-color": color } as CSSProperties}
      >
        <div className="mindmap-outline-child-shell">
          <span className="mindmap-outline-child-rail" style={{ "--node-color": color, zIndex: -(index + 1) } as CSSProperties} aria-hidden="true" />
          <div className="mindmap-outline-node-clip">
            <div className={`mindmap-outline-row${hasChildren ? " is-interactive" : ""}`}>
              <div className="mindmap-outline-marker-column">
                <span className="mindmap-outline-marker-spacer" aria-hidden="true" />
                {hasChildren ? <button
                  type="button"
                  className="mindmap-outline-toggle mindmap-outline-marker"
                  style={{ "--node-color": color } as CSSProperties}
                  aria-expanded={!isCollapsed}
                  aria-label={isCollapsed ? text(`展开“${node.name}”`, `Expand “${node.name}”`) : text(`收起“${node.name}”`, `Collapse “${node.name}”`)}
                  onClick={() => toggleNode(key)}
                /> : <span className="mindmap-outline-marker" style={{ "--node-color": color } as CSSProperties} aria-hidden="true" />}
              </div>
              <div className="mindmap-outline-topic">
                {node.kind === "chapter" ? <MindmapTimestamp timestamp={node.timestamp} locate={locate} /> : null}
                {hasChildren ? <button
                  type="button"
                  className="mindmap-outline-node-label"
                  aria-expanded={!isCollapsed}
                  aria-label={isCollapsed ? text(`展开“${node.name}”`, `Expand “${node.name}”`) : text(`收起“${node.name}”`, `Collapse “${node.name}”`)}
                  onClick={() => toggleNode(key)}
                >{mindmapLines(node.name)}</button> : <span className="mindmap-outline-node-label">{mindmapLines(node.name)}</span>}
              </div>
            </div>
            {hasChildren && !isCollapsed ? <MindmapBranches
              nodes={node.children || []}
              sectionIndex={sectionIndex}
              locate={locate}
              collapsed={collapsed}
              toggleNode={toggleNode}
              text={text}
              path={key}
              depth={depth + 1}
              parentColor={color}
            /> : null}
          </div>
        </div>
      </li>;
    })}
  </ul>;
}

function mindmapLines(value: string) {
  return value.split("\n").map((line, index) => <span key={`${line}-${index}`} className={index ? "mindmap-outline-label-line translation-block" : "mindmap-outline-label-line"}>{line}</span>);
}

function MindmapTimestamp({ timestamp, locate }: { timestamp?: number | null; locate: (value?: number | null, anchor?: HTMLElement | null) => void }) {
  const { text } = useLanguage();
  const value = finiteTimestamp(timestamp);
  if (value == null) return <span className="mindmap-timestamp mindmap-timestamp-empty">--:--</span>;
  const label = mindmapTimeLabel(value);
  return <button
    type="button"
    className="mindmap-timestamp"
    data-time={value}
    data-locate-seconds={value}
    aria-label={text(`定位到逐字稿 ${label}`, `Locate transcript at ${label}`)}
    onClick={(event) => { event.stopPropagation(); locate(value, event.currentTarget); }}
  >{label}<Crosshair aria-hidden="true" /></button>;
}

function MarkmapToolbarIcon({ kind }: { kind: "plus" | "minus" | "fit" | "recursive" }) {
  const paths = {
    plus: "M9 5v4h-4v2h4v4h2v-4h4v-2h-4v-4z",
    minus: "M5 9h10v2h-10z",
    fit: "M4 7h2v-2h2v4h-4zM4 13h2v2h2v-4h-4zM16 7h-2v-2h-2v4h4zM16 13h-2v2h-2v-4h4z",
    recursive: "M16 4h-12v12h12v-8h-8v4h2v-2h4v4h-8v-8h10z",
  } as const;
  return <svg className="mindmap-markmap-icon" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path stroke="none" fill="currentColor" fillRule="evenodd" d={paths[kind]} /></svg>;
}

function markmapStyle(id: string): string {
  return `.markmap.${id}{--markmap-font:300 16px/20px sans-serif;--markmap-text-color:var(--mindmap-text-primary);--markmap-circle-open-bg:var(--mindmap-canvas-background)}
  .markmap.${id} .markmap-node>circle{cursor:default;stroke-width:1.5px;transition:r 150ms ease,fill 150ms ease}
  .markmap.${id} .markmap-node-expandable>circle{cursor:pointer}
  .markmap.${id} .mindmap-node-hit-layer{pointer-events:none}
  .markmap.${id} .mindmap-node-hit-layer>circle.mindmap-node-hit-target{cursor:pointer;pointer-events:all;fill:transparent;stroke:transparent;stroke-width:0}
  .markmap.${id} .mindmap-node-hit-layer>rect.mindmap-time-hit-target{cursor:pointer;pointer-events:all;fill:transparent;stroke:none}
  .markmap.${id} .markmap-node-expandable:hover>circle:not(.mindmap-node-hit-target){r:6px}
  .markmap.${id} .markmap-foreign>div{max-width:620px;color:var(--mindmap-text-primary);font:300 16px/20px sans-serif}
  .markmap.${id} .mindmap-node-copy{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:5px;width:max-content;max-width:620px;min-width:0;padding:1px 0;white-space:normal}
  .markmap.${id} .mindmap-node-copy{font:300 16px/20px sans-serif;color:var(--mindmap-text-primary)}
  .markmap.${id} .mindmap-node-copy[data-depth=0]{font-weight:300;color:var(--mindmap-text-primary)}
  .markmap.${id} .mindmap-node-copy[data-depth=1]{font-weight:300;color:var(--mindmap-text-primary)}
  .markmap.${id} .mindmap-node-time{display:inline-flex;align-items:center;gap:2px;height:20px;border:0;border-radius:9999px;padding:0 4px;appearance:none;background:var(--mindmap-time-background);color:var(--mindmap-text-muted);font:300 14px/20px "Roboto Mono",ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer}
  .markmap.${id} .mindmap-node-time:focus-visible{outline:2px solid var(--accent-primary);outline-offset:2px}
  .markmap.${id} .mindmap-node-time-icon{display:inline-block;width:20px;height:20px;margin:-3px;flex:0 0 20px}
  .markmap.${id} .mindmap-node-line{display:block;min-width:0;grid-column:2;cursor:text;user-select:text;-webkit-user-select:text}
  .markmap.${id} .mindmap-node-copy[data-timed=false] .mindmap-node-line{grid-column:1/-1}
  .markmap.${id} .mindmap-node-line.is-translation{border-left:4px solid color-mix(in srgb,var(--accent-primary) 40%,transparent);color:var(--mindmap-text-muted);font-size:inherit;padding-left:8px}
  .markmap.${id} .markmap-node[data-depth="1"]>line{stroke-width:4px}
  .markmap.${id} .markmap-node[data-depth="2"]>line{stroke-width:2px}
  .markmap.${id} .markmap-node[data-depth="3"]>line{stroke-width:1.5px}
  .markmap.${id} .markmap-link[data-depth="2"]{stroke-width:2px}
  .markmap.${id} .markmap-link[data-depth="3"]{stroke-width:1.5px}
  .markmap.${id} .markmap-link[data-depth="4"],.markmap.${id} .markmap-link[data-depth="5"]{stroke-width:1.5px}
  .markmap.${id} .markmap-link{stroke-linecap:round;stroke-linejoin:round;opacity:.9}`;
}

function stopGraphTextGesture(event: Event) {
  event.stopPropagation();
}

function syncGraphInteractionSemantics(svg: SVGSVGElement) {
  const graphGroup = svg.querySelector<SVGGElement>(":scope > g");
  if (!graphGroup) return;
  let hitLayer = graphGroup.querySelector<SVGGElement>(":scope > .mindmap-node-hit-layer");
  if (!hitLayer) {
    hitLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
    hitLayer.classList.add("mindmap-node-hit-layer");
    hitLayer.setAttribute("aria-hidden", "true");
    graphGroup.appendChild(hitLayer);
  }
  const activeHitPaths = new Set<string>();
  syncMindmapTimestampTargets(svg, graphGroup, hitLayer);
  svg.querySelectorAll<SVGGElement>(".markmap-node").forEach((node) => {
    const copy = node.querySelector<HTMLElement>(":scope > foreignObject .mindmap-node-copy");
    const expandable = copy?.dataset.expandable === "true";
    node.classList.toggle("markmap-node-expandable", expandable);
    node.classList.toggle("markmap-node-terminal", !expandable);
    const visibleCircle = [...node.children].find((child): child is SVGCircleElement => child instanceof SVGCircleElement && !child.classList.contains("mindmap-node-hit-target"));
    const hitPath = node.getAttribute("data-path");
    if (expandable && visibleCircle && hitPath) {
      activeHitPaths.add(hitPath);
      ensureCircleHitTarget(svg, hitLayer, hitPath, node, visibleCircle);
    }
  });
  hitLayer.querySelectorAll<SVGCircleElement>(":scope > circle.mindmap-node-hit-target").forEach((target) => {
    if (!activeHitPaths.has(target.dataset.mindmapHitPath || "")) target.remove();
  });
  svg.querySelectorAll<HTMLElement>(".mindmap-node-line").forEach((line) => {
    if (line.dataset.mindmapSelectionGuard === "true") return;
    line.dataset.mindmapSelectionGuard = "true";
    line.addEventListener("pointerdown", stopGraphTextGesture);
    line.addEventListener("mousedown", stopGraphTextGesture);
    line.addEventListener("click", stopGraphTextGesture);
  });
}

function ensureCircleHitTarget(svg: SVGSVGElement, hitLayer: SVGGElement, hitPath: string, node: SVGGElement, visibleCircle: SVGCircleElement) {
  const hitTarget = [...hitLayer.children].find((child): child is SVGCircleElement => child instanceof SVGCircleElement && child.dataset.mindmapHitPath === hitPath);
  const target = hitTarget || document.createElementNS("http://www.w3.org/2000/svg", "circle");
  if (!hitTarget) {
    target.classList.add("mindmap-node-hit-target");
    target.dataset.mindmapHitPath = hitPath;
    target.dataset.mindmapHitGuard = "true";
    target.addEventListener("pointerdown", stopGraphTextGesture);
    target.addEventListener("mousedown", stopGraphTextGesture);
    target.addEventListener("dblclick", stopGraphTextGesture);
    target.addEventListener("click", (event) => {
      event.stopPropagation();
      const source = event as MouseEvent;
      const currentCircle = [...svg.querySelectorAll<SVGGElement>(`.markmap-node[data-path="${hitPath}"]`)]
        .map((currentNode) => [...currentNode.children].find((child): child is SVGCircleElement => child instanceof SVGCircleElement && !child.classList.contains("mindmap-node-hit-target")))
        .find(Boolean);
      currentCircle?.dispatchEvent(new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        view: window,
        detail: source.detail,
        screenX: source.screenX,
        screenY: source.screenY,
        clientX: source.clientX,
        clientY: source.clientY,
        button: source.button,
        buttons: source.buttons,
        ctrlKey: source.ctrlKey,
        altKey: source.altKey,
        shiftKey: source.shiftKey,
        metaKey: source.metaKey,
      }));
    });
    hitLayer.appendChild(target);
  }
  target.setAttribute("cx", visibleCircle.getAttribute("cx") || "0");
  target.setAttribute("cy", visibleCircle.getAttribute("cy") || "0");
  target.setAttribute("transform", node.getAttribute("transform") || "");
  const radius = Number(visibleCircle.getAttribute("r"));
  target.setAttribute("r", String(Number.isFinite(radius) ? Math.max(8, radius + 2) : 8));
}

function waitForMarkmapLayout(svg: SVGSVGElement): Promise<void> {
  return new Promise((resolve) => {
    let frameCount = 0;
    let stableFrames = 0;
    let previousSignature = "";
    const check = () => {
      const nodes = [...svg.querySelectorAll(".markmap-node")];
      const foreign = [...svg.querySelectorAll(".markmap-foreign")];
      const signature = foreign.map((element) => {
        const rect = element.getBoundingClientRect();
        return `${rect.width.toFixed(2)}:${rect.height.toFixed(2)}`;
      }).join("|");
      const settled = nodes.length > 0 && foreign.length >= nodes.length && foreign.every((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      if (settled && signature === previousSignature) stableFrames += 1;
      else stableFrames = 0;
      previousSignature = signature;
      if ((settled && stableFrames >= 2) || frameCount >= 120) {
        resolve();
        return;
      }
      frameCount += 1;
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
}

type GraphData = ReturnType<typeof toMarkmapData>;

function withFoldCleared(node: GraphData): GraphData {
  return {
    ...node,
    payload: { ...node.payload, fold: 0 },
    children: node.children?.map(withFoldCleared),
  };
}

// markmap treats `payload.fold` as a flag, not a depth: `1` hides one node's
// children and `2` is the sentinel that recursively folds an entire subtree.
// The model owns the default folding, so the graph is always projected with it
// and "expand all" is expressed by clearing every fold to `0` — no depth
// argument reaches the fully expanded view.
function graphDataFor(
  mindmap: Parameters<typeof toMarkmapData>[0],
  timeLabel: Parameters<typeof toMarkmapData>[1],
  translationOnly: boolean,
  fullyExpanded: boolean,
): GraphData {
  const data = toMarkmapData(mindmap, timeLabel, true, translationOnly);
  return fullyExpanded ? withFoldCleared(data) : data;
}

function readMarkmapScale(svg: SVGSVGElement | null): number | null {
  const transform = svg?.querySelector(":scope > g")?.getAttribute("transform") || "";
  const match = transform.match(/scale\(([-+\d.eE]+)\)/);
  const value = match ? Number(match[1]) : Number.NaN;
  return Number.isFinite(value) ? value : null;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  readGlobalStyles,
  readPodwiseStyles,
} from "../support/source-contract.mjs";

test("keeps transcript controls in the feature-owned stylesheet", async () => {
  const [rootLayout, episodeLayout, globals, alignmentCss, transcriptReader, transcriptSearch, transcriptTools, transcriptCss] = await Promise.all([
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/layout.tsx", import.meta.url), "utf8"),
    readGlobalStyles(),
    readPodwiseStyles(),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript-reader.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript/use-transcript-search.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript/use-transcript-tools.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/episode-transcript.css", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(rootLayout, /episode-(?:transcript|chat)\.css/);
  assert.match(episodeLayout, /episode-transcript\.css[\s\S]*episode-chat\.css/);
  const selectionCss = await readFile(new URL("../../app/dashboard/episodes/[id]/transcript/selection-toolbar.module.css", import.meta.url), "utf8");
  assert.match(selectionCss, /position: absolute; z-index: 32/);
  assert.match(transcriptCss, /\.transcript-turn-translation\s*\{[^}]*border-left:\s*4px/s);
  assert.match(transcriptCss, /\.transcript-speaker-heading\s*\{[^}]*display:\s*flex/s);
  assert.match(transcriptCss, /\.transcript-turn-copy > span\.active\s*\{[^}]*background:\s*var\(--accent-primary\)/s);
  assert.match(transcriptCss, /\.transcript-tool-rail \.ui-glass-control\s*\{[^}]*--ui-glass-resting-alpha:\s*50%/s);
  assert.doesNotMatch(transcriptCss, /\.transcript-(?:tool-button|follow-locator):not\(\.ui-glass-control\)/);
  assert.match(selectionCss, /@keyframes enter/);
  assert.match(transcriptCss, /\.transcript-follow-toast\s*\{[^}]*position:\s*fixed;[^}]*top:\s*20px;[^}]*min-height:\s*54px;[^}]*border-radius:\s*var\(--radius-control\);[^}]*padding:\s*16px/s);
  assert.match(transcriptCss, /@keyframes transcript-toast-in/);
  assert.match(transcriptCss, /@media \(max-width:\s*639px\)[\s\S]*?\.transcript-follow-toast\s*\{[^}]*left:\s*50%;[^}]*width:\s*calc\(100vw - 32px\)/s);
  assert.match(selectionCss, /@media\(max-width:363px\)[\s\S]*?button:last-child/s);
  assert.match(transcriptCss, /\.transcript-search-panel\s*\{[^}]*position:\s*fixed;[^}]*background:\s*var\(--surface-paper\)/s);
  assert.match(transcriptCss, /\.transcript-search-results\s*\{[^}]*border-top:\s*1px solid var\(--border-subtle\)/s);
  assert.match(transcriptCss, /\.transcript-search-result-label\s*\{[^}]*border-radius:\s*999px;[^}]*font-size:\s*14px/s);
  assert.match(transcriptCss, /\.transcript-search-results mark\s*\{[^}]*background:\s*#fef08a/s);
  assert.match(transcriptReader, /useTranscriptSearch\(\{ turns: blocks \}\)/);
  assert.match(transcriptReader, /createPortal\(<section ref=\{searchPanelRef\} className="transcript-search-panel" role="dialog" tabIndex=\{-1\}/);
  assert.match(transcriptReader, /<\/section>, document\.body\)/);
  assert.doesNotMatch(transcriptReader, /className="transcript-search-panel"[^>]*aria-modal/);
  assert.match(transcriptReader, /jumpOpen \? <TranscriptTimeDialog mode="jump"/);
  assert.doesNotMatch(globals, /\.transcript-jump-panel/);
  assert.match(transcriptSearch, /window\.addEventListener\("pointerdown", closeOutside\)/);
  assert.match(transcriptSearch, /window\.addEventListener\("keydown", closeOnEscape\)/);
  assert.doesNotMatch(transcriptTools, /searchOpen|searchTriggerRef/);
  assert.doesNotMatch(globals, /\.transcript-sentence-actions\b/);
  assert.doesNotMatch(globals, /\.transcript-search-(?:panel|results|list|count|clear|submit|result)/);
  assert.doesNotMatch(globals, /\.transcript-(?:turn|speaker)/);
  assert.doesNotMatch(globals, /\.transcript-follow-toast\b|@keyframes transcript-toast-in/);
  assert.doesNotMatch(alignmentCss, /\.transcript-sentence-actions\b/);
  assert.doesNotMatch(alignmentCss, /\.transcript-(?:turn|speaker)/);
  assert.doesNotMatch(alignmentCss, /\.transcript-follow-toast\b/);
  assert.doesNotMatch(alignmentCss, /\.transcript-search-(?:panel|results|list|count|clear|submit|result)/);
});

test("renders Highlights as transcript-grounded quote cards with secondary local persistence", async () => {
  const [workspaceSource, workspaceContent, highlights, resolver, alignmentCss] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-content.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-highlights.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../lib/transcript-evidence.ts", import.meta.url), "utf8"),
    readPodwiseStyles(),
  ]);
  const workspace = `${workspaceSource}\n${workspaceContent}`;

  assert.match(workspace, /<EpisodeHighlights/);
  assert.doesNotMatch(workspace, /highlightText|saveSuggestedHighlight|ai-suggested-highlights/);
  assert.doesNotMatch(workspace, /AI suggestions · not saved|Suggested highlights|My highlights/);
  assert.match(highlights, /resolveTranscriptEvidence/);
  assert.match(highlights, /afterSeconds: chronologicalFloor/);
  assert.match(highlights, /if \(!match\) return \{ \.\.\.highlight, sentence: null, startSeconds: null \}/);
  assert.match(highlights, /className="episode-highlight-card"/);
  assert.match(highlights, /className="episode-highlight-play"/);
  assert.match(highlights, /className="episode-highlight-locate"/);
  assert.match(highlights, /className="episode-highlight-share"/);
  assert.match(highlights, /disabled=\{!resolved\}/);
  assert.match(highlights, /<AppIcon name="circle-play" size=\{16\}/);
  assert.match(highlights, /<AppIcon name="crosshair" size=\{16\}/);
  assert.match(highlights, /<AppIcon name="share-up" size=\{16\}/);
  assert.match(highlights, /timeLabel\(item\.startSeconds\)\.padStart\(5, "0"\)/);
  assert.doesNotMatch(highlights, /episode-highlight-manual-tools|添加本机高亮|Add a local highlight/);
  assert.match(highlights, /window\.requestAnimationFrame\(\(\) => shareTriggerRef\.current\?\.focus\(\)\)/);
  assert.doesNotMatch(highlights, /item\.reason|--:--/);
  assert.match(resolver, /minimumScore \?\? 0\.56/);
  assert.match(resolver, /minimumContiguousCharacters \?\? 10/);
  assert.doesNotMatch(resolver, /index \/|sentences\.length|fallbackSeconds/);
  assert.match(alignmentCss, /\.workspace-content-highlights\s*\{[^}]*width:\s*min\(672px, calc\(100% - 48px\)\)/s);
  assert.match(alignmentCss, /\.episode-highlight-list\s*\{[^}]*gap:\s*24px/s);
  assert.match(alignmentCss, /\.episode-highlight-card\s*\{[^}]*border-radius:\s*6px;[^}]*padding:\s*8px 12px 12px/s);
  assert.match(alignmentCss, /\.episode-highlight-card blockquote\s*\{[^}]*font-size:\s*18px;[^}]*line-height:\s*28px/s);
  assert.match(alignmentCss, /\.episode-highlight-actions\s*\{[^}]*justify-content:\s*flex-start/s);
  assert.match(alignmentCss, /\.episode-highlight-card blockquote::after\s*\{[^}]*content:\s*"”"/s);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)[\s\S]*?\.episode-highlight-card blockquote\s*\{[^}]*font-size:\s*16px;[^}]*line-height:\s*24px/s);
  assert.match(alignmentCss, /@media \(max-width:\s*639px\)[\s\S]*?\.workspace-content-highlights\s*\{[^}]*width:\s*calc\(100% - 32px\)/s);
});

test("renders Keywords as the reference single-column reading flow without legacy extraction chrome", async () => {
  const [workspaceSource, workspaceContent, keywords, globalsCss, alignmentCss] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-content.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-keywords.tsx", import.meta.url), "utf8"),
    readGlobalStyles(),
    readPodwiseStyles(),
  ]);
  const workspace = `${workspaceSource}\n${workspaceContent}`;

  assert.match(workspace, /<EpisodeKeywords/);
  assert.match(keywords, /className="episode-keywords"/);
  assert.match(keywords, /className="episode-keyword-icon"/);
  assert.match(keywords, /className="episode-keyword-description"/);
  assert.doesNotMatch(keywords, /episode-keyword-hit-target|onClick|data-seek-seconds/);
  assert.doesNotMatch(`${workspace}\n${keywords}`, /模型提取|AI extracted/);
  assert.doesNotMatch(keywords, /<q>|<small>/);
  assert.doesNotMatch(workspace, /ai-keyword-grid/);
  assert.doesNotMatch(globalsCss, /\.ai-keyword-grid/);
  assert.match(alignmentCss, /\.workspace-content-keywords\s*\{[^}]*width:\s*min\(672px, calc\(100% - 48px\)\)[^}]*padding-top:\s*16px/s);
  assert.match(alignmentCss, /\.episode-keywords\s*\{[^}]*flex-direction:\s*column;[^}]*gap:\s*16px/s);
  assert.match(alignmentCss, /\.episode-keyword-title\s*\{[^}]*border-bottom:\s*2px solid color-mix[^}]*font-family:\s*var\(--font-ui\)[^}]*font-size:\s*18px;[^}]*line-height:\s*28px/s);
  assert.match(alignmentCss, /\.episode-keyword-description\s*\{[^}]*border:\s*0;[^}]*border-radius:\s*6px;[^}]*padding:\s*8px 12px;[^}]*font-size:\s*18px;[^}]*line-height:\s*28px/s);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)[\s\S]*\.workspace-content-keywords\s*\{[^}]*width:\s*calc\(100% - 48px\)[^}]*padding-top:\s*16px/s);
  assert.match(alignmentCss, /@media \(max-width:\s*639px\)[\s\S]*\.workspace-content-keywords\s*\{[^}]*width:\s*calc\(100% - 32px\)[^}]*padding-top:\s*16px/s);
  assert.match(globalsCss, /@media \(max-width:\s*760px\)[\s\S]*\.related-episodes\s*\{[^}]*margin-top:\s*64px/s);
});

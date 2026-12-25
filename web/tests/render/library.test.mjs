import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import { createNextServer } from "../support/next-server.mjs";
import { readStylesheets } from "../support/source-contract.mjs";

const nextServer = createNextServer({ projectRoot: new URL("../../", import.meta.url), port: 3417 });

before(nextServer.start);
after(nextServer.stop);

const render = (pathname) => nextServer.render(pathname);

test("keeps library indexes compact, responsive, and free of legacy title panels", async () => {
  const [episodes, episodeHelp, episodeRow, episodeControl, podcasts, podcastRow, podcastControl, nav, librarySelect, shell, dashboardLayout, layout, css, controlsCss, dialogsCss, episodeActionsCss, addToListCss, responsiveCss, touchCss, libraryTouchCss, rowsCss] = await Promise.all([
    Promise.all(["page.tsx", "library-episodes-toolbar.tsx", "library-episode-selection.ts"].map(name => readFile(new URL("../../app/dashboard/episodes/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/episodes/library-episode-help-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/library-episode-row.tsx", import.meta.url), "utf8"),
    Promise.all(["library-episode-control-dialog.tsx", "library-episode-control-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/episodes/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    // Web page + shared surface; iOS renders the same surface with a native data hook.
    Promise.all(["page.tsx", "podcasts-library-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/podcasts/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["library-podcast-row.tsx", "library-podcast-row-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/podcasts/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/podcasts/library-podcast-control-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/LibraryNav.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/LibrarySelect.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/library-alignment.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/library-controls.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/library-dialogs.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/library-episode-actions.module.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/episode-add-to-list.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/responsive-system.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/touch-interactions.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/library-touch.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/library-rows.css", import.meta.url), "utf8"),
  ]);

  for (const pathname of ["/dashboard/episodes", "/dashboard/podcasts"]) {
    const response = await render(pathname);
    assert.equal(response.status, 200);
  }

  assert.match(episodes, /podwise-library-page episodes-library-page/);
  assert.match(episodes, /library-status-scroller/);
  assert.match(episodes, /stickyAnchorRef: statusToolbarRef/);
  assert.match(episodes, /titleAnchorRef: navigationRef/);
  assert.match(episodes, /getScrollTarget: getDashboardScrollTarget/);
  assert.match(episodes, /useLibraryTabRailScroll/);
  assert.match(episodes, /"inbox"[\s\S]*"updates"[\s\S]*"stars"[\s\S]*"read"[\s\S]*"process"[\s\S]*"history"[\s\S]*"imports"[\s\S]*"uploads"/);
  assert.match(episodes, /EPISODE_API_STATE[\s\S]*process: "process"[\s\S]*history: "history"[\s\S]*imports: "imports"[\s\S]*uploads: "uploads"/);
  const libraryLoader = await readFile(new URL("../../app/dashboard/episodes/use-library-episodes.ts", import.meta.url), "utf8");
  assert.match(episodes, /useLibraryEpisodes\(EPISODE_API_STATE\[view\]\)/);
  assert.match(libraryLoader, /state=\$\{state\}&sort=newest&limit=300/);
  assert.match(episodes, /SEARCH_VIEWS = new Set<EpisodeView>\(\["stars", "read", "process", "imports", "uploads"\]\)/);
  assert.match(episodes, /normalizeEpisodeTitle\(episode\.title\)\.includes\(normalizeEpisodeTitle\(query\)\)/);
  assert.match(episodes, /\/api\/episodes\/inbox\/dismiss/);
  assert.match(episodes, /view === "inbox" \|\| view === "updates"/);
  assert.match(episodes, /view === "inbox" \? <button[^>]*className="episode-dismiss"/s);
  assert.match(episodes, /SEARCH_VIEWS\.has\(view\) \? <form className="library-single-search episode-search-row"/);
  assert.doesNotMatch(episodes, /view === "process"[\s\S]*episode\.transcript_status|view === "history"[\s\S]*play_position_seconds|view === "imports"[\s\S]*import_source_type|view === "uploads"[\s\S]*import_source_type/);
  assert.match(episodes, /className="library-status-tabs" role="tablist"/);
  assert.equal((episodes.match(/className="library-status-divider"/g) || []).length, 2);
  assert.match(episodes, /className="library-status-help/);
  assert.match(episodes, /LibraryEpisodeHelpDialog/);
  assert.match(episodeHelp, /Episode Sections|帮助|onSelect/);
  assert.match(episodeHelp, /<label>/);
  assert.match(episodeHelp, /event\.stopPropagation\(\)/);
  for (const label of ["Inbox", "Updates", "Stars", "Read", "Process", "Play History", "Imports", "Uploads"]) {
    assert.match(episodeHelp, new RegExp(label));
  }
  assert.match(episodeHelp, /event\.key === "Escape"/);
  assert.match(episodeHelp, /useBackdropDismiss\(close, state === "open"\)/);
  const backdropDismiss = await readFile(new URL("../../components/use-backdrop-dismiss.ts", import.meta.url), "utf8");
  assert.match(backdropDismiss, /event\.target !== event\.currentTarget/);
  assert.match(backdropDismiss, /event\.preventDefault\(\)/);
  assert.match(episodes, /LibraryEpisodeRow/);
  assert.match(episodes, /LibrarySelect/);
  assert.match(episodes, /value: "all"[\s\S]*value: "ready"/);
  assert.match(episodes, /useLibraryEpisodes\(EPISODE_API_STATE\[view\]\)/);
  assert.doesNotMatch(episodes, /\/api\/podcasts\/refresh|\/api\/jobs\/|setInterval/);
  assert.match(episodes, /disabled=\{refreshing\} aria-busy=\{refreshing\}/);
  assert.match(episodes, /<LibraryActivityIcon kind="refresh" busy=\{refreshing\}/);
  assert.doesNotMatch(episodes, /<select|Unplayed|Starred|Queue|Completed/);
  assert.doesNotMatch(episodes, /page-title-row|title-stat|library-toolbar|My library|我的资料库|所有音频|All audio/);
  assert.doesNotMatch(episodes, /<EpisodeCard/);
  const episodeSurface = await readFile(new URL("../../app/dashboard/episodes/library-episode-row-surface.tsx", import.meta.url), "utf8");
  assert.match(episodeRow, /<LibraryEpisodeRowSurface/);
  assert.match(episodeSurface, /library-episode-row/);
  assert.match(episodeRow, /LibraryEpisodeControlDialog/);
  assert.match(episodeSurface, /aria-haspopup=\{renderMore \? "menu" : "dialog"\}/);
  assert.match(episodeSurface, /renderMore \? renderMore\(more\) : more/);
  assert.match(episodeRow, /usePlayer/);
  assert.match(episodeRow, /player\.playEpisode/);
  assert.match(episodeRow, /\/api\/episodes\/\$\{episode\.id\}\/state/);
  assert.match(episodeRow, /"starred" \| "completed" \| "is_read"/);
  assert.match(episodeRow, /await player\.addToQueue\(episode\.id, position\)/);
  assert.match(episodeRow, /queueEpisode\("next"\)/);
  assert.match(episodeRow, /queueEpisode\("end"\)/);
  assert.match(episodeControl, /<Link[^>]*href=\{`\/dashboard\/episodes\/\$\{episode\.id\}`\}/);
  assert.doesNotMatch(episodeRow, /window\.location\.assign/);
  assert.match(episodeRow, /read=\{ready && state\.is_read\}/);
  assert.match(episodeControl, /ready && props\.read/);
  assert.match(episodeControl, /onMarkUnread/);
  assert.match(episodeControl, /queued\?: boolean/);
  assert.match(episodeControl, /className=\{!isQueue && props\.queued \? styles\.queued : undefined\}/);
  assert.match(episodeControl, /Remove from Library/);
  assert.match(episodeControl, /data-remove=/);
  assert.match(episodeRow, /\/api\/episodes\/\$\{episode\.id\}\/library/);
  assert.doesNotMatch(episodeRow, /\/api\/episodes\/\$\{episode\.id\}\/process/);
  assert.match(episodeRow, /EpisodeAddToListDialog/);
  assert.match(dashboardLayout, /<PlayerProvider>/);

  for (const action of ["Play Now", "Play Next", "Add to End", "AI Process", "Star", "Mark Complete", "Add to List", "Share", "Close"]) {
    assert.match(episodeControl, new RegExp(action));
  }
  assert.match(episodeControl, /role="dialog"/);
  assert.match(episodeControl, /aria-modal="true"/);
  assert.match(episodeControl, /\[data-control-action\]/);
  assert.match(episodeControl, /event\.key === "Escape"/);
  assert.match(episodeControl, /event\.key !== "Tab"/);
  assert.match(episodeControl, /useBackdropDismiss/);
  assert.match(episodeControl, /data-control-close/);

  assert.match(podcasts, /podwise-library-page podcasts-library-page/);
  assert.match(podcasts, /"following", "stars", "private"/);
  assert.match(podcasts, /podcast-search-row/);
  assert.match(podcasts, /LibraryPodcastRow/);
  assert.match(podcasts, /useDiscoveryQuery<LibraryPodcast\[\]>\("\/api\/podcasts"\)/);
  assert.match(podcasts, /usePodcasts=\{useLibraryPodcasts\} Row=\{LibraryPodcastRow\}/);
  assert.match(podcasts, /LibrarySelect/);
  assert.match(podcasts, /value: "follow"[\s\S]*value: "update"/);
  assert.match(podcasts, /normalizePodcastTitle\(item\.title\)\.includes\(keyword\)/);
  assert.doesNotMatch(podcasts, /<select|value: "title"|item\.description.*includes\(keyword\)/);
  assert.match(podcasts, /view !== "following" \|\| \(item\.following !== false && item\.following !== 0\)/);
  assert.match(podcasts, /view !== "stars" \|\| Boolean\(item\.starred\)/);
  assert.doesNotMatch(podcasts, /page-title-row|title-stat|library-toolbar|Added podcasts|已添加播客|RSS 来源|retain their RSS/);
  assert.doesNotMatch(podcasts, /<PodcastCard/);
  assert.match(podcastRow, /library-podcast-row/);
  assert.match(podcastRow, /plainText\(currentPodcast\.description\)/);
  assert.match(podcastRow, /Follow: /);
  assert.match(podcastRow, /Update: /);
  assert.match(podcastRow, /data-ui-interactive="surface"/);
  assert.match(podcastRow, /<Link[\s\S]*className="library-podcast-main"[\s\S]*href=\{`\/dashboard\/podcasts\/\$\{currentPodcast\.id\}`\}[\s\S]*<h3>\{currentPodcast\.title\}<\/h3>/s);
  assert.doesNotMatch(podcastRow, /<h3><Link/);
  assert.match(podcastRow, /aria-haspopup="dialog"/);
  assert.match(podcastRow, /useTimedPresence\(200\)/);
  assert.match(podcastRow, /following: false/);
  assert.match(podcastRow, /EpisodeAddToListDialog/);
  assert.doesNotMatch(podcastRow, /role="menu"|aria-haspopup="menu"|library-row-menu-popover/);
  for (const action of ["Star", "Add to List", "Share", "Unfollow", "Close"]) {
    assert.match(podcastControl, new RegExp(action));
  }
  assert.match(podcastControl, /Podcast Control Dialog/);
  assert.match(podcastControl, /role="dialog"/);
  assert.match(podcastControl, /event\.key === "Escape"/);
  assert.match(podcastControl, /event\.key !== "Tab"/);

  assert.match(nav, /library-section-header/);
  assert.match(nav, /\/dashboard\/episodes\/upload/);
  assert.match(nav, /\/dashboard\/new/);
  for (const icon of ["disc-3", "podcast", "scissors", "list"]) assert.match(nav, new RegExp(`icon: "${icon}"`));
  assert.match(librarySelect, /role="combobox"/);
  assert.match(librarySelect, /role="listbox"/);
  assert.match(librarySelect, /role="option"/);
  assert.match(librarySelect, /useTimedPresence\(150\)/);
  assert.match(librarySelect, /event\.key === "Escape"/);
  assert.match(librarySelect, /event\.key === "ArrowDown"/);
  assert.match(shell, /dashboard-go-top/);
  assert.match(shell, /className="topbar-feedback" icon="feedback-share"/);
  assert.match(shell, /library-index-shell/);
  assert.match(shell, /dashboard-container-scrollarea/);
  assert.match(shell, /className="topbar-add-content" href="\/dashboard\/new" icon="plus"/);
  for (const stylesheet of ["library-alignment.css", "library-controls.css", "library-dialogs.css", "library-touch.css", "library-rows.css"]) {
    const importPattern = new RegExp(`import "\\./${stylesheet.replaceAll(".", "\\.")}";`, "g");
    assert.equal((layout.match(importPattern) || []).length, 1, `${stylesheet} must have one root import`);
  }
  assert.match(layout, /import "\.\/episode-add-to-list\.css"/);
  assert.match(addToListCss, /\.episode-list-dialog\s*\{/);
  assert.doesNotMatch(touchCss, /\.library-tabs|\.library-toolbar/);
  assert.match(libraryTouchCss, /\.library-tabs\s*\{[\s\S]*touch-action:\s*pan-x/s);
  assert.match(libraryTouchCss, /\.library-toolbar select\s*\{[^}]*min-height:\s*44px/s);
  assert.match(libraryTouchCss, /\.library-tabs::-webkit-scrollbar\s*\{[^}]*display:\s*none/s);
  assert.match(libraryTouchCss, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*\.library-tabs\s*\{[^}]*scroll-behavior:\s*auto/s);
  assert.doesNotMatch(css, /\.library-(?:episode|podcast|clip|list)-row\s*\{/);
  assert.doesNotMatch(css, /\.library-status-tabs\s*\{|\.library-select\s*\{|\.library-single-search\s*\{/);
  assert.doesNotMatch(css, /\.library-episode-help-layer\s*\{|\.library-list-dialog\s*\{|\.library-episode-control-layer\s*\{/);
  assert.match(rowsCss, /\.library-episode-row,[\s\S]*\.library-podcast-row\s*\{/s);
  assert.doesNotMatch(rowsCss, /\.library-clip-row\s*\{/);
  assert.match(rowsCss, /\.library-list-row\s*\{/);
  assert.match(rowsCss, /@media \(max-width:\s*760px\)[\s\S]*\.library-episode-row,[\s\S]*\.library-podcast-row/s);
  assert.match(css, /body:has\(\.podwise-library-page\) \.page-frame\s*\{[^}]*padding:\s*16px 24px 110px/s);
  assert.match(controlsCss, /\.library-status-scroller\s*\{[^}]*overflow-x:\s*auto/s);
  assert.match(controlsCss, /\.library-status-tabs\s*\{[^}]*height:\s*32px/s);
  assert.match(controlsCss, /\.library-status-group\s*\{[^}]*display:\s*flex;[^}]*gap:\s*8px/s);
  assert.match(controlsCss, /\.library-status-divider\s*\{[^}]*width:\s*1px;[^}]*height:\s*24px;[^}]*margin:\s*0/s);
  assert.match(controlsCss, /\.episodes-status-toolbar > \.library-refresh,[\s\S]*\.episodes-status-toolbar > \.library-status-overflow-mobile\s*\{[^}]*width:\s*36px/s);
  assert.match(controlsCss, /\.episodes-status-toolbar > \.library-refresh,[\s\S]*\.episodes-status-toolbar > \.library-status-overflow-mobile\s*\{[^}]*border:\s*1px solid var\(--line\)/s);
  assert.match(controlsCss, /\.library-status-tabs \.library-refresh \.is-spinning\s*\{[^}]*animation:\s*library-refresh-spin 1s linear infinite/s);
  assert.match(controlsCss, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*\.library-status-tabs \.library-refresh \.is-spinning\s*\{[^}]*animation:\s*none/s);
  assert.match(css, /\.library-scroll-toolbar\s*\{[^}]*position:\s*sticky;[^}]*z-index:\s*35;[^}]*top:\s*48px;[^}]*height:\s*40px/s);
  assert.doesNotMatch(css, /body:has\(\.podwise-library-page\) \.topbar\s*\{[^}]*background:\s*var\(--paper\)/s);
  assert.match(controlsCss, /\.podcast-search-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 576px\) 128px 40px/s);
  assert.match(controlsCss, /\.episode-search-row\.library-single-search\s*\{[^}]*margin-top:\s*16px/s);
  assert.match(controlsCss, /\.episode-filter-row\.is-filter-only\s*\{[^}]*justify-content:\s*flex-start/s);
  assert.match(controlsCss, /\.library-select-listbox\s*\{[^}]*position:\s*absolute;[^}]*top:\s*calc\(100% \+ 4px\)/s);
  assert.match(dialogsCss, /\.library-episode-help-layer\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*92/s);
  assert.match(dialogsCss, /\.library-episode-help-dialog\s*\{[^}]*width:\s*min\(512px, calc\(100vw - 32px\)\)/s);
  assert.match(rowsCss, /\.library-episode-row\s*\{[^}]*min-height:\s*150px/s);
  assert.match(dialogsCss, /\.library-episode-control-layer\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*90;[^}]*inset:\s*0;[^}]*var\(--surface-canvas\)[^}]*backdrop-filter:\s*blur\(4px\)/s);
  assert.match(dialogsCss, /body:has\(\.library-episode-control-layer\)\s*\{[^}]*overflow:\s*hidden/s);
  assert.match(dialogsCss, /\.library-episode-control-dialog\s*\{[^}]*width:\s*512px;[^}]*height:\s*510px;[^}]*overflow:\s*visible/s);
  assert.match(dialogsCss, /\.library-episode-control-panel\s*\{[^}]*height:\s*510px;[^}]*display:\s*flex;[^}]*border:\s*1px solid var\(--line\);[^}]*border-radius:\s*8px/s);
  assert.match(dialogsCss, /\.library-episode-control-main\s*\{[^}]*flex:\s*0 0 436px/s);
  assert.match(dialogsCss, /\.library-episode-control-identity > img,[\s\S]*bottom:\s*8px;[^}]*width:\s*72px;[^}]*height:\s*72px/s);
  assert.match(dialogsCss, /\.library-episode-control-identity strong\s*\{[^}]*font-size:\s*16px;[^}]*line-height:\s*24px;[^}]*font-weight:\s*400/s);
  assert.match(dialogsCss, /\.library-episode-control-actions\s*\{[^}]*height:\s*356px;[^}]*gap:\s*12px;[^}]*margin-top:\s*16px;[^}]*padding:\s*0 16px/s);
  assert.match(dialogsCss, /\.library-episode-help-dialog:not\(\.is-drawer\) \.library-episode-help-list label\s*\{[\s\S]*background:\s*var\(--surface-muted\)/s);
  assert.match(episodeActionsCss, /data-read="true"[\s\S]*?height:\s*396px/);
  assert.match(dialogsCss, /\.library-episode-control-group button\s*\{[^}]*justify-content:\s*flex-start;[^}]*gap:\s*8px;[^}]*border:\s*1px solid var\(--line\)/s);
  assert.match(dialogsCss, /@media \(max-width:\s*760px\)[\s\S]*\.library-episode-control-dialog\s*\{[^}]*width:\s*100vw;[^}]*min-width:\s*0;[^}]*max-width:\s*100vw;[^}]*height:\s*min\(526px, 100dvh\)/s);
  assert.match(dialogsCss, /@media \(max-width:\s*760px\)[\s\S]*\.library-episode-control-panel\s*\{[^}]*height:\s*min\(510px, calc\(100dvh - 16px\)\);[^}]*margin-top:\s*16px;[^}]*border-radius:\s*10px 10px 0 0/s);
  assert.doesNotMatch(episodeRow, /library-row-menu-popover|aria-haspopup="menu"/);
  assert.match(rowsCss, /\.library-podcast-row\s*\{[^}]*min-height:\s*0;[^}]*background:\s*transparent;[^}]*0 1px 2px/s);
  assert.match(rowsCss, /\.library-podcast-copy > p\s*\{[^}]*font-size:\s*16px;[^}]*line-height:\s*24px/s);
  assert.match(rowsCss, /\.library-podcast-row > \.library-row-more\s*\{[^}]*width:\s*57px;[^}]*border-left:\s*1px solid transparent/s);
  assert.match(dialogsCss, /\.library-episode-control-dialog\.is-podcast\s*\{[^}]*width:\s*512px;[^}]*height:\s*326px/s);
  assert.match(dialogsCss, /\.library-episode-control-group\.is-two-row\s*\{[^}]*height:\s*80px;[^}]*repeat\(2, 1fr\)/s);
  assert.match(dialogsCss, /@media \(max-width:\s*1023px\)[\s\S]*\.library-episode-control-dialog\.is-podcast\s*\{[^}]*width:\s*min\(576px, 100vw\);[^}]*height:\s*342px/s);
  assert.match(responsiveCss, /--z-player-drawer:\s*70/);
  assert.match(rowsCss, /@media \(max-width:\s*760px\)[\s\S]*\.library-episode-main,[\s\S]*grid-template-columns:\s*48px minmax\(0, 1fr\)/s);
  assert.match(rowsCss, /@media \(max-width:\s*760px\)[\s\S]*\.library-episode-copy h3\s*\{[^}]*font-size:\s*16px;[^}]*line-height:\s*24px/s);
  assert.match(rowsCss, /@media \(max-width:\s*760px\)[\s\S]*\.library-podcast-copy h3\s*\{[^}]*font-size:\s*18px;[^}]*line-height:\s*28px/s);
  assert.match(rowsCss, /@media \(max-width:\s*760px\)[\s\S]*\.library-episode-copy > p\s*\{[^}]*font-size:\s*12px;[^}]*line-height:\s*16px/s);
  assert.match(controlsCss, /\.podcasts-scroll-toolbar,[\s\S]*\.lists-scroll-toolbar\s*\{[^}]*margin-top:\s*0/s);
  assert.match(controlsCss, /@media \(max-width:\s*760px\)[\s\S]*\.podcast-library-list\s*\{[^}]*margin-top:\s*16px/s);
});

test("finishes the compact Podwise library shell for clips and lists", async () => {
  const [clips, lists, nav, shell, css, controlsCss, dialogsCss, matrix, labPackage] = await Promise.all([
    // Web page + shared surface; iOS renders the same surface with native data and review.
    Promise.all(["page.tsx", "clips-library-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/clips/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["page.tsx", "lists-content.tsx"].map(file => readFile(new URL("../../app/dashboard/lists/" + file, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../components/LibraryNav.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/library-alignment.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/library-controls.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/library-dialogs.css", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/library-row-interaction-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);

  for (const pathname of ["/dashboard/clips", "/dashboard/lists"]) {
    const response = await render(pathname);
    assert.equal(response.status, 200);
  }

  assert.match(clips, /podwise-library-page clips-library-page/);
  assert.match(clips, /library-single-search clips-library-search/);
  assert.match(clips, /queryDraft/);
  assert.match(clips, /setQuery\(queryDraft\)/);
  assert.match(clips, /<ClipCard/);
  assert.match(clips, /startClipReview/);
  assert.match(clips, /EpisodeClipActionsDialog/);
  assert.doesNotMatch(clips, /<audio/);
  assert.match(clips, /No clips yet\. Create one from the player\./);
  assert.doesNotMatch(clips, /page-title-row|title-stat|clips-toolbar|Audio clips|音频片段|Keep moments worth revisiting|收藏值得反复收听/);

  assert.match(lists, /podwise-library-page lists-library-page/);
  assert.match(lists, /LibraryNav ref=\{navigationRef\} onCreateList/);
  assert.match(lists, /"episodes", "podcasts", "clips"/);
  assert.match(lists, /library-status-tabs lists-status-tabs/);
  assert.match(lists, /library-scroll-toolbar lists-scroll-toolbar/);
  assert.match(clips, /titleAnchorRef: navigationRef/);
  assert.match(lists, /library-single-search lists-library-search/);
  assert.match(lists, /<ListEditor/);
  assert.match(lists, /cards.kind/);
  assert.match(lists, /cards.count/);
  assert.match(lists, /preview_images/);
  assert.match(lists, /<ListControlDialog/);
  const listControl = await readFile(new URL("../../app/dashboard/lists/list-control-dialog.tsx", import.meta.url), "utf8");
  assert.match(listControl, /LibraryControlSurface/);
  const controlSurface = await readFile(new URL("../../components/LibraryControlSurface.tsx", import.meta.url), "utf8");
  assert.match(controlSurface, /showModal/);
  assert.match(controlSurface, /onCancel/);
  assert.match(controlSurface, /createPortal/);
  assert.match(lists, /openMenuTriggerRef\.current\?\.focus/);
  assert.match(lists, /library-list-row-menu/);
  assert.doesNotMatch(lists, /data-ui-interactive="surface"|ui-reveal-card/);
  assert.match(lists, /\/api\/lists/);
  assert.match(lists, /method: editing \? "PUT" : "POST"/);
  assert.match(lists, /method: "DELETE"/);
  assert.match(lists, /Create your first list\./);
  assert.doesNotMatch(lists, /collections-heading|collection-grid|collection-card|Organize episodes worth returning|把值得反复收听/);

  assert.match(nav, /onCreateList/);
  assert.match(nav, /library-create-action/);
  for (const route of ["episodes", "podcasts", "clips", "lists"]) assert.ok(shell.includes(`"/dashboard/${route}"`));
  assert.match(shell, /\? libraryIndexRoute/);
  assert.doesNotMatch(shell, /const isLibraryRoute/);
  assert.match(controlsCss, /\.clips-library-page \.library-section-header\s*\{[^}]*margin-bottom:\s*0/s);
  assert.match(controlsCss, /\.library-single-search\s*\{[^}]*width:\s*624px;[^}]*grid-template-columns:\s*minmax\(0, 576px\) 40px/s);
  assert.match(css, /\.lists-status-tabs\s*\{[^}]*margin-top:\s*0/s);
  assert.match(css, /\.lists-library-search\s*\{[^}]*margin-top:\s*16px/s);
  assert.match(dialogsCss, /\.library-list-dialog\s*\{[^}]*width:\s*512px;[^}]*height:\s*392px;[^}]*padding:\s*24px;[^}]*border-radius:\s*8px/s);
  assert.match(css, /@media \(max-width:\s*760px\)[\s\S]*\.library-section-actions \.library-create-action\s*\{[^}]*width:\s*100%;[^}]*height:\s*32px/s);
  assert.match(controlsCss, /@media \(max-width:\s*760px\)[\s\S]*\.clips-library-search\s*\{[^}]*margin-top:\s*0/s);
  assert.match(dialogsCss, /@media \(max-width:\s*760px\)[\s\S]*\.library-list-dialog\s*\{[^}]*width:\s*100%;[^}]*min-height:\s*412px;[^}]*border-radius:\s*0/s);
  assert.match(matrix, /phone-320[\s\S]*phone-390[\s\S]*tablet-768[\s\S]*desktop-1024[\s\S]*desktop-1440/s);
  assert.match(matrix, /touch-390/);
  assert.match(matrix, /page\.keyboard\.press\("Escape"\)/);
  assert.match(matrix, /focusByKeyboard/);
  assert.match(matrix, /name: "phone-320"[^\n]*row: \{ x: 0, y: 240, width: 320, height: 124 \}/);
  assert.match(matrix, /name: "desktop-1440"[^\n]*row: \{ x: 200, y: 220, width: 1216, height: 110 \}/);
  assert.match(matrix, /aria-pressed/);
  assert.match(matrix, /stateWrites\.at\(-1\)\?\.following === false/);
  assert.match(matrix, /dialogState === "closed"/);
  assert.match(matrix, /page\.goBack/);
  assert.match(matrix, /name: "main-navigation"/);
  assert.match(matrix, /"cover", "description", "date", "blank"/);
  assert.match(matrix, /More navigated to/);
  assert.match(matrix, /request\.method\(\) !== "GET" \|\| sensitive/);
  assert.match(matrix, /Saved Podcast-row geometry and interaction facts plus local five-width safety regression; all mutation checks use browser-intercepted responses/);
  assert.match(labPackage, /"library-row-interaction-matrix": "node scripts\/library-row-interaction-matrix\.mjs"/);
  assert.match(labPackage, /"library-partitions-matrix": "node scripts\/library-partitions-matrix\.mjs"/);
});

test("refreshes podcast RSS metadata without downloading audio", async () => {
  const catalog = await readFile(new URL("../../app/dashboard/podcasts/[id]/use-podcast-catalog.ts", import.meta.url), "utf8");
  assert.match(catalog, /`\/api\/podcasts\/\$\{podcastId\}\/catalog-refresh`/);
  assert.doesNotMatch(catalog, /\/api\/podcasts\/import/);
  assert.match(catalog, /scope=catalog/);
  assert.match(catalog, /\/api\/jobs\/\$\{job.job_id\}/);
  assert.match(catalog, /AbortController/);
  assert.match(catalog, /setSyncing\(true\)/);
  assert.match(catalog, /await latestLoad\.current\(\);[\s\S]*if \(loaded && !controller.signal.aborted\)/);
});

test("ships the compact list overview and responsive detail workflow", async () => {
  const [overview, detail, detailLayout, rootLayout, css, apiSource, nav, shell, labPackage, matrix, fixture] = await Promise.all([
    Promise.all(["page.tsx", "lists-content.tsx"].map(file => readFile(new URL("../../app/dashboard/lists/" + file, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["collection-detail.tsx", "collection-detail-surface.tsx"].map(file => readFile(new URL("../../app/dashboard/lists/[id]/" + file, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/lists/[id]/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readStylesheets("collections-personal.css", "collections-detail.css"),
    readFile(new URL("../../../src/podcast_news_lab/library/list_api.py", import.meta.url), "utf8"),
    readFile(new URL("../../components/LibraryNav.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/personal-list-detail-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/personal-list-detail-fixture.mjs", import.meta.url), "utf8"),
  ]);

  assert.match(overview, /podwise-library-page lists-library-page/);
  assert.match(overview, /library-list-row/);
  assert.match(overview, /library-list-menu/);
  assert.match(overview, /list\.kind \? list\.kind === view/);
  assert.match(overview, /<ListEditor/);
  assert.doesNotMatch(overview, /collection-grid|collection-card|Create collection/);
  assert.match(detail, /collection-detail-title/);
  assert.match(detail, /collection-detail-search/);
  assert.match(detail, /Empty list/);
  assert.match(detail, /Add all to queue/);
  assert.match(detail, /LibraryEpisodeRow/);
  assert.match(detail, /collection-podcast-list/);
  assert.match(detail, /LibraryPodcastRow/);
  assert.match(detail, /!visibleEpisodes\.length && !visiblePodcasts\.length/);
  assert.match(detail, /listContext=/);
  assert.match(detail, /onStateChange=/);
  assert.match(detail, /closeOverlay/);
  assert.match(detail, /event\.key === "Escape"/);
  assert.match(detail, /"\/api\/lists\/" \+ listId \+ "\/episodes\/" \+ id/);
  assert.match(detail, /Each episode can currently belong to one collection/);
  assert.doesNotMatch(detail, /collection-detail-back/);
  assert.doesNotMatch(detail, /useDashboardScrollChrome/);
  assert.doesNotMatch(detail, /collection-detail-hero|collection-hero-pattern|collection-collage|CollectionCollage/);
  assert.doesNotMatch(detail, /Episodes\)\}<\/h2>|This collection is empty|A personal collection/);
  assert.match(css, /\.collection-detail-search\s*\{[^}]*min\(624px[^}]*height:\s*40px/s);
  assert.match(css, /\.collection-detail-page \.collection-episode-row\s*\{[^}]*min-height:\s*150px[^}]*grid-template-columns:\s*64px/s);
  assert.match(css, /\.collection-detail-page \.collection-podcast-list\s*\{[^}]*display:\s*grid;[^}]*gap:\s*8px;[^}]*margin-top:\s*16px/s);
  assert.match(css, /\.collection-detail-page \.collection-detail-empty\s*\{[^}]*border:\s*0[^}]*background:\s*transparent/s);
  assert.match(css, /@media \(max-width:\s*600px\)[\s\S]*grid-template-columns:\s*48px minmax\(0, 1fr\) 44px/s);
  assert.match(css, /@media \(max-width:\s*600px\)/);
  assert.match(css, /\.collection-modal-backdrop\s*\{[^}]*position:\s*fixed/s);
  assert.doesNotMatch(css, /\.collection-detail-back\s*\{[^}]*position:\s*fixed/s);
  assert.match(detailLayout, /import "\.\.\/\.\.\/\.\.\/collections-personal\.css";[\s\S]*import "\.\.\/\.\.\/\.\.\/collections-detail\.css";/);
  assert.doesNotMatch(rootLayout, /collections-personal\.css|collections-detail\.css/);
  assert.match(labPackage, /"personal-list-detail-matrix": "node scripts\/personal-list-detail-matrix\.mjs"/);
  assert.match(matrix, /phone-320[\s\S]*phone-390[\s\S]*tablet-768[\s\S]*desktop-1024[\s\S]*desktop-1440/);
  assert.match(matrix, /desktop-1440-reduced/);
  assert.match(matrix, /\/dashboard\/lists\/\$\{fixture\.collection\.id\}/);
  assert.match(matrix, /role=menu/);
  assert.match(matrix, /Episode Control Dialog/);
  assert.match(fixture, /record\.method !== "GET"/);
  assert.match(fixture, /audit\.forbiddenRequests\.push/);
  assert.match(fixture, /fixture\.invalid/);
  assert.match(shell, /const isListDetail = \/\^\\\/dashboard\\\/lists\\\/\[\^\/\]\+\$\//);
  assert.match(shell, /isPodcastDetail \|\| isListDetail/);
  assert.match(apiSource, /@router\.get\("\/api\/lists\/\{list_id\}"\)/);
  assert.match(apiSource, /@router\.put\("\/api\/lists\/\{list_id\}\/episodes\/\{episode_id\}"\)/);
  assert.match(apiSource, /@router\.delete\("\/api\/lists\/\{list_id\}\/episodes\/\{episode_id\}"\)/);
  assert.match(nav, /pathname\.startsWith/);
});

test("search results open Podwise's enlarged view from a zoom-in button", async () => {
  const [page, dialog, css, cardCss, client] = await Promise.all([
    readFile(new URL("../../app/dashboard/search/search-workbench-surface.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/search/search-result-preview.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/search/search-result-preview.module.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/global-search.css", import.meta.url), "utf8"),
    readFile(new URL("../../lib/content-search.ts", import.meta.url), "utf8"),
  ]);
  // The card button opens the dialog instead of navigating; the header opens the page.
  assert.match(page, /<AppIcon name="zoom-in" size=\{16\} \/>/);
  assert.match(page, /aria-haspopup="dialog"/);
  assert.doesNotMatch(page, /className="global-result-open" href=/);
  assert.match(dialog, /showModal\(\)/);
  assert.match(dialog, /onCancel=\{event => \{ event\.preventDefault\(\); requestClose\(\); \}\}/);
  assert.match(dialog, /useBackdropDismiss\(requestClose/);
  assert.match(client, /\/api\/search\/preview\/\$\{kind\}\/\$\{id\}/);
  // Geometry measured on Podwise at five widths (2026-10-28).
  assert.match(css, /composes: surface from "\.\.\/\.\.\/\.\.\/components\/library-modal-backdrop\.module\.css"/);
  assert.match(css, /width: 768px;/);
  assert.match(css, /padding: 16px 32px 16px 16px;/);
  assert.match(css, /max-height: 70dvh;/);
  assert.match(css, /animation: enter 200ms ease;/);
  assert.match(css, /@media \(max-width: 639px\) \{\n {2}\.dialog \{ width: 100%; border-radius: 0; \}/);
  assert.match(cardCss, /\.global-result-open \{[^}]*border-radius: 6px;[^}]*background: var\(--surface-paper\);/);
});

test("ships the two-family Podwise search flow with direct catalog opens", async () => {
  const [rootLayout, searchLayout, page, css, shell, hotkeys, legacyApiSource, legacyServiceSource, searchClient, catalogPage, catalogOpen, labPackage, searchMatrix, searchFixture] = await Promise.all([
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/search/layout.tsx", import.meta.url), "utf8"),
    Promise.all(["search-workbench.tsx", "search-workbench-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/search/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/global-search.css", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerHotkeysDialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../../src/podcast_news_lab/search/legacy_api.py", import.meta.url), "utf8"),
    readFile(new URL("../../../src/podcast_news_lab/search/legacy_service.py", import.meta.url), "utf8"),
    Promise.all(["../../lib/content-search.ts", "../../../packages/podcast-domain/src/content-search-core.ts"].map(path => readFile(new URL(path, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/catalog/open/page.tsx", import.meta.url), "utf8"),
    Promise.all(["catalog-open.tsx", "catalog-open-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/catalog/open/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/search-directory-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/search-directory-fixture.mjs", import.meta.url), "utf8"),
  ]);
  const apiSource = `${legacyApiSource}\n${legacyServiceSource}`;

  assert.doesNotMatch(rootLayout, /global-search\.css/);
  assert.match(searchLayout, /import "\.\.\/\.\.\/global-search\.css";/);
  assert.match(page, /role="search"/);
  assert.match(page, /Episodes/);
  assert.match(page, /Podcasts/);
  assert.doesNotMatch(page, /role="tab"[^\n]*Transcripts/);
  // Results match titles and show notes only; transcript excerpts never surface (L-436).
  assert.doesNotMatch(page, /match_excerpt/);
  assert.match(page, /excerptAround\(episode\.description/);
  assert.match(page, /podcasts found from iTunes/);
  assert.match(page, /podcastResults\.length > EPISODES_PER_PAGE/);
  assert.match(page, /hasLocalResults=\{podcastResults\.length > 0\}/);
  assert.match(page, /global-directory-results\$\{hasLocalResults \? "" : " is-first"\}/);
  assert.match(css, /\.global-directory-results\.is-first\s*\{\s*margin-top:\s*0/);
  assert.match(css, /grid-template-columns:\s*repeat\(2/);
  assert.match(css, /@media \(max-width:\s*639px\)/);
  assert.match(css, /height:\s*40px/);
  assert.match(css, /\.global-result-copy > span:not\(\.global-result-podcast\)/);
  assert.match(shell, /className="topbar-feedback" icon="feedback-share"/);
  assert.match(shell, /className="topbar-add-content" href="\/dashboard\/new" icon="plus"/);
  assert.match(shell, /const isSearchRoute = pathname === "\/dashboard\/search"/);
  assert.doesNotMatch(shell, /const openSearch =|addEventListener\("keydown", openSearch/);
  assert.match(hotkeys, /Toggle sync with audio/);
  assert.doesNotMatch(hotkeys, /Search library/);
  assert.match(apiSource, /@router\.get\("\/api\/search"\)/);
  // Episode hits come from titles and show notes; the transcript group stays empty.
  assert.match(apiSource, /"transcripts": \[\]/);
  assert.match(apiSource, /excerpt_around\(/);
  assert.doesNotMatch(apiSource, /transcript_excerpt_by_episode/);
  assert.match(searchClient, /Promise\.allSettled/);
  assert.match(searchClient, /\/api\/apple\/content-search/);
  assert.match(searchClient, /directoryEpisodes/);
  assert.match(searchClient, /episode_limit=100/);
  assert.match(searchClient, /content-search-ranking/);
  assert.match(searchClient, /catalogOpenHref/);
  assert.match(page, /mergeEpisodeSearchResults/);
  assert.match(page, /mergePodcastSearchResults/);
  assert.doesNotMatch(page, /bundle\.directoryEpisodes\.map/);
  assert.match(page, /type EpisodeSearchResult/);
  assert.match(page, /apple-\$\{result\.episode\.track_id\}/);
  assert.match(page, /catalogOpenHref\("episode"/);
  // Each card's corner button previews its own result (episodes and podcasts alike).
  assert.match(page, /Preview \$\{title\}/);
  assert.match(page, /<PreviewButton title=\{episode\.title\}/);
  assert.doesNotMatch(page, /Import \$\{episode\.title\}/);
  assert.doesNotMatch(page, /\/dashboard\/new\?tab=import&url=/);
  assert.match(catalogPage, /Suspense/);
  assert.match(catalogOpen, /\/api\/apple\/catalog\/resolve/);
  assert.match(searchClient, /\/dashboard\/catalog\/open\?/);
  assert.match(catalogOpen, /router\.replace\(`\/dashboard\/(?:podcasts|episodes)/);
  assert.match(catalogOpen, /new AbortController/);
  assert.match(catalogOpen, /重试/);
  assert.match(catalogOpen, /返回搜索/);
  assert.doesNotMatch(catalogOpen, /\/api\/podcasts\/import/);
  assert.match(page, /<span className="global-result-cover">/);
  assert.match(page, /<span className="global-result-podcast">/);
  assert.doesNotMatch(page, /<Link className="global-result-cover"/);
  assert.match(page, /aria-busy=\{pending\}/);
  assert.match(page, /global-search-skeleton-grid/);
  assert.doesNotMatch(page, /name=\{loading \? "loader" : "search"\}/);
  assert.match(css, /\.global-search-skeleton-grid > div\s*\{[^}]*height:\s*240px;[^}]*animation:\s*global-search-pulse 2s cubic-bezier\(\.4, 0, \.6, 1\) infinite/s);
  assert.match(css, /@media \(max-width:\s*1279px\)[\s\S]*\.global-search-skeleton-grid\s*\{\s*grid-template-columns:\s*1fr/);
  assert.match(labPackage, /"search-directory-matrix"/);
  assert.match(searchMatrix, /fixture\.directory\.episodes\.length !== 100/);
  assert.match(searchMatrix, /read-only search emitted mutations/);
  assert.match(searchMatrix, /installSearchDirectoryFixtureRoutes/);
  assert.match(searchMatrix, /apiAudit\.forbiddenRequests\.length/);
  assert.doesNotMatch(searchMatrix, /await fetch\(/);
  assert.match(searchFixture, /page\.route\("\*\*\/api\/\*\*"/);
  assert.match(searchFixture, /url\.pathname === "\/api\/search"/);
  assert.match(searchFixture, /url\.pathname === "\/api\/apple\/content-search"/);
  assert.match(searchFixture, /url\.pathname === "\/api\/episodes"/);
  assert.match(searchFixture, /Search directory matrix rejected/);
});

test("ships a shared responsive add-content and local-audio workflow", async () => {
  const [home, addPage, workbench, importFlow, uploadPage, canonicalUploadPage, shell, layout, css, searchClient] = await Promise.all([
    Promise.all(["page.tsx", "home-page-client.tsx", "home-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/home/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["../../app/dashboard/new/page.tsx", "../../components/AddContentWorkbenchSurface.tsx"].map(path => readFile(new URL(path, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["AddContentWorkbench.tsx", "AddContentWorkbenchSurface.tsx"].map(name => readFile(new URL("../../components/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["ImportFlowDialog.tsx", "ImportFlowSurface.tsx"].map(name => readFile(new URL("../../components/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["page.tsx", "audio-upload-form.tsx"].map(name => readFile(new URL("../../app/dashboard/upload/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/episodes/upload/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/add-content.css", import.meta.url), "utf8"),
    readFile(new URL("../../lib/content-search.ts", import.meta.url), "utf8"),
  ]);

  assert.match(home, /<AddContentWorkbench compact/);
  assert.match(addPage, /add-page-grid/);
  assert.match(addPage, /<AddContentWorkbench page/);
  assert.match(workbench, /role="tab"/);
  assert.match(workbench, /router\.push\(`\/dashboard\/search/);
  assert.doesNotMatch(workbench, /await prepareContentSearch/);
  assert.match(searchClient, /\/api\/apple\/content-search/);
  assert.match(workbench, /<ImportFlowDialog/);
  assert.match(importFlow, /importSourceLabel\(url\)/);
  assert.match(importFlow, /useState<ImportVisibility>\("public"\)/);
  assert.match(importFlow, /<ContentSourceMark provider="youtube" \/>/);
  assert.match(importFlow, /name="lock-open" size=\{16\}/);
  assert.match(importFlow, /name="lock-keyhole" size=\{16\}/);
  assert.match(importFlow, /Public: Visible to everyone/);
  assert.match(importFlow, /Confirm Visibility/);
  assert.match(importFlow, /Import as Public/);
  assert.match(importFlow, /Importing\.\.\./);
  assert.match(importFlow, /Import Successful/);
  assert.match(importFlow, /View Episode/);
  assert.match(importFlow, /Go to Library/);
  const importJob = await readFile(new URL("../../components/use-import-job.ts", import.meta.url), "utf8");
  assert.match(importJob, /\/api\/podcasts\/import/);
  assert.match(importJob, /\/api\/jobs\/\$\{job\.job_id\}/);
  assert.match(importFlow, /\/dashboard\/episodes\?view=imports/);
  assert.match(importFlow, /if \(step === "progress"\) return/);
  assert.match(importFlow, /document\.body\.style\.overflow = "hidden"/);
  assert.match(importFlow, /event\.key !== "Tab"/);
  assert.match(importFlow, /last\?\.focus\(\)/);
  assert.match(importFlow, /first\.focus\(\)/);
  assert.match(layout, /data-scroll-behavior="smooth"/);
  assert.match(workbench, /YouTube/);
  assert.match(workbench, /小宇宙/);
  assert.match(workbench, /Search Podcasts & Episodes/);
  assert.match(workbench, /Import via URL/);
  assert.match(workbench, /Supported Import Sources/);
  assert.match(workbench, /\/dashboard\/episodes\/upload/);
  assert.match(uploadPage, /MAX_UPLOAD_BYTES = 500 \* 1024 \* 1024/);
  assert.match(uploadPage, /new XMLHttpRequest\(\)/);
  assert.match(uploadPage, /request\.upload\.addEventListener\("progress"/);
  assert.match(uploadPage, /form\.append\("title"/);
  assert.match(uploadPage, /form\.append\("description"/);
  assert.match(uploadPage, /form\.append\("keywords"/);
  assert.match(uploadPage, /form\.append\("speakers"/);
  assert.match(uploadPage, /onDrop=\{drop\}/);
  assert.match(uploadPage, /Upload Audio/);
  assert.match(uploadPage, /View All Uploads/);
  assert.match(uploadPage, /Guidelines/);
  assert.match(uploadPage, /Keywords/);
  assert.match(uploadPage, /Speakers/);
  assert.match(uploadPage, /Separate multiple keywords with commas/);
  assert.match(uploadPage, /Separate multiple speakers with commas/);
  assert.match(uploadPage, /name="complete"/);
  assert.doesNotMatch(uploadPage, /upload-step|audio-upload-card|Back to add content|Local audio/);
  assert.match(canonicalUploadPage, /\.\.\/\.\.\/upload\/page/);
  assert.match(shell, /pathname !== "\/dashboard\/episodes\/upload"/);
  assert.match(shell, /isAddContentRoute/);
  assert.match(shell, /className="topbar-feedback" icon="feedback-share"/);
  assert.match(shell, /className="topbar-add-content" href="\/dashboard\/new" icon="plus"/);
  assert.match(layout, /import "\.\/add-content\.css"/);
  assert.match(css, /\.add-content-workbench\.is-page\s*\{[^}]*width:\s*min\(768px, 100%\);[^}]*padding-top:\s*100px/s);
  const importCss = await readFile(new URL("../../components/import-flow.css", import.meta.url), "utf8");
  assert.match(importCss, /\.import-flow-backdrop\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--surface-canvas\) 80%, transparent\);[^}]*backdrop-filter:\s*blur\(4px\)/s);
  assert.match(importCss, /\.import-flow-dialog\s*\{[^}]*width:\s*min\(512px, 100%\);[^}]*border-radius:\s*8px/s);
  assert.match(importCss, /\.import-visibility-options\s*\{[^}]*gap:\s*8px/s);
  assert.match(importCss, /\.import-visibility-options > button\s*\{[^}]*width:\s*100%;[^}]*min-height:\s*40px/s);
  assert.match(importCss, /\.import-flow-dialog > footer\.is-stacked\s*\{[^}]*display:\s*grid;[^}]*justify-content:\s*stretch/s);
  assert.match(css, /\.upload-page\s*\{[^}]*width:\s*min\(672px, 100%\)/s);
  assert.match(css, /\.upload-page \.audio-drop-zone,[\s\S]*min-height:\s*160px;[^}]*max-height:\s*160px/s);
  assert.match(css, /\.upload-field-help\s*\{[^}]*margin-top:\s*4px;[^}]*font-size:\s*14px;[^}]*line-height:\s*20px/s);
  assert.match(css, /\.upload-save\s*\{[^}]*height:\s*40px;[^}]*gap:\s*4px/s);
  assert.match(css, /\.upload-guidelines h2\s*\{[^}]*font-size:\s*14px;[^}]*line-height:\s*20px/s);
  assert.match(css, /\.upload-guidelines ul\s*\{[^}]*gap:\s*4px;[^}]*margin:\s*8px 0 0;[^}]*font-size:\s*14px/s);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*\.add-content-input-row\s*\{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\)/s);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*body:has\(\.upload-page\) \.page-frame\s*\{[^}]*padding:\s*8px 16px/s);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*\.upload-page \.audio-drop-zone,[\s\S]*min-height:\s*180px;[^}]*max-height:\s*180px/s);
  assert.match(css, /@media \(max-width: 360px\)/);
});

function readPodcastDetailSources(...files) {
  return Promise.all(files.map(file => readFile(new URL(`../../app/dashboard/podcasts/[id]/${file}`, import.meta.url), "utf8"))).then(parts => parts.join("\n"));
}

test("ships a Podwise-aligned responsive podcast detail page", async () => {
  const [rootLayout, podcastLayout, page, actions, unfollowDialog, detailSelect, row, listDialog, css, matrix, fixture] = await Promise.all([
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/podcasts/[id]/layout.tsx", import.meta.url), "utf8"),
    // Each Web wrapper is read with the shared surface it renders; iOS consumes the same surfaces.
    readPodcastDetailSources("podcast-detail.tsx", "podcast-detail-surface.tsx"),
    readPodcastDetailSources("podcast-detail-actions.tsx", "podcast-detail-actions-surface.tsx"),
    readFile(new URL("../../app/dashboard/podcasts/[id]/podcast-unfollow-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/podcasts/[id]/podcast-detail-select.tsx", import.meta.url), "utf8"),
    readPodcastDetailSources("podcast-episode-row.tsx", "podcast-episode-row-surface.tsx"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-add-to-list-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/podcast-detail.css", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/podcast-detail-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/podcast-detail-fixture.mjs", import.meta.url), "utf8"),
  ]);
  const globalThemeCss = await readFile(new URL("../../app/globals-theme.css", import.meta.url), "utf8");

  assert.doesNotMatch(rootLayout, /podcast-detail\.css/);
  assert.match(podcastLayout, /import "\.\.\/\.\.\/\.\.\/podcast-detail\.css";/);
  assert.match(page, /function podcastDescriptionText/);
  assert.match(page, /split\(\/<br\\s\*\\\/\?>\|<\\\/p\\s\*>\/gi\)/);
  assert.match(page, /collapsed: blocks\.join\(" "\)/);
  assert.match(page, /expanded: blocks\.join\("\\n"\)/);
  assert.match(page, /PodcastDetailActions/);
  assert.match(page, /PodcastEpisodeRow/);
  assert.match(page, /useCatalog\(podcastId, sort, text, query, filter === "ready"\)/);
  assert.match(page, /useCatalog=\{usePodcastCatalog\}/);
  const surfaces = await readPodcastDetailSources("podcast-detail-surface.tsx", "podcast-detail-actions-surface.tsx", "podcast-episode-row-surface.tsx");
  assert.doesNotMatch(surfaces, /from "next\/|lib\/api"|usePlayer|navigator\.(share|clipboard)|fetch\(/);
  const catalog = await readFile(new URL("../../app/dashboard/podcasts/[id]/use-podcast-catalog.ts", import.meta.url), "utf8");
  assert.match(catalog, /scope=catalog&podcast_id=\$\{podcastId\}/);
  assert.doesNotMatch(catalog, /detail\.in_library\s*\?/);
  assert.match(page, /className="podcast-search-submit"/);
  assert.match(page, /normalizeCatalogQuery/);
  assert.match(page, /const visible = episodes/);
  assert.doesNotMatch(page, /episode\.title\} \$\{episode\.description/);
  assert.match(page, /const searching = loadingEpisodes \|\| loadingMore/);
  assert.match(page, /PodcastCatalogFooter/);
  assert.match(page, /disabled=\{searching \|\| loadingEpisodes\}/);
  assert.match(page, /searching \? <PodcastCatalogSpinner size=\{16\}/);
  assert.match(page, /className="podcast-pull-latest"/);
  assert.match(page, /syncing \? "loader" : "arrow-down-to-line"/);
  assert.match(page, /useDashboardScrollChrome/);
  assert.match(page, /stickyAnchorRef: actionsRef/);
  assert.match(page, /titleAnchorRef: titleRef/);
  assert.match(page, /className="podcast-detail-description-toggle"/);
  assert.match(page, /aria-expanded={descriptionExpanded}/);
  assert.match(page, /name="microphone" size=\{20\}/);
  assert.match(page, /<PodcastDetailSelect[\s\S]*leadingIcon="filter"[\s\S]*leadingIcon="sort"/s);
  assert.doesNotMatch(page, /value="pending"|value="title"|<select/);
  assert.doesNotMatch(page, /podcast-detail-back|podcast-detail-header-actions|navigator\.share/);

  assert.match(actions, /\/api\/podcasts\/\$\{podcast\.id\}\/state/);
  assert.match(actions, /\/api\/lists\/\$\{list\.id\}\/podcasts\/\$\{podcast\.id\}/);
  assert.match(actions, /role="menu"/);
  assert.match(actions, /role="menuitemcheckbox"[\s\S]*aria-checked=\{notificationsEnabled\}/);
  assert.match(actions, /data-state=\{moreState\}/);
  assert.match(actions, /name="square-check-big"[\s\S]*Notification[\s\S]*Disable/s);
  assert.match(actions, /name="rss"[\s\S]*RSS[\s\S]*Copy/s);
  assert.match(actions, /name="compass"[\s\S]*name="square-arrow-out"/s);
  assert.match(actions, /className="podcast-menu-separator" role="separator"/);
  assert.match(actions, /event\.key !== "Escape"/);
  assert.match(actions, /navigator\.clipboard\.writeText\(podcast\.feed_url\)/);
  assert.match(actions, /contentType="podcast"/);
  assert.match(actions, /podcast\.following !== false && podcast\.following !== 0/);
  assert.match(actions, /following \? openUnfollow\(\) : void updateState\(\{ following: true \}\)/);
  assert.match(actions, /state: unfollowState[\s\S]*isMounted: unfollowIsMounted[\s\S]*useTimedPresence\(150\)/s);
  assert.match(actions, /updateState\(\{ following: false \}\)/);
  assert.doesNotMatch(actions, /disabled=\{podcast\.in_library/);
  assert.match(unfollowDialog, /role="alertdialog"/);
  assert.match(unfollowDialog, /data-state=\{state\}/);
  assert.match(unfollowDialog, /aria-hidden=\{!open\}/);
  assert.match(unfollowDialog, /You can follow again later, and any processed episodes will not be lost\./);
  assert.match(unfollowDialog, /event\.key === "Escape"/);
  assert.match(unfollowDialog, /useBackdropDismiss/);
  assert.match(unfollowDialog, /cancelRef\.current\?\.focus\(\)/);
  assert.match(actions, /className="podcast-add-list"[\s\S]*name="import"/);
  assert.match(detailSelect, /role="combobox"/);
  assert.match(detailSelect, /role="listbox"/);
  assert.match(detailSelect, /role="option"/);
  assert.match(detailSelect, /useTimedPresence\(150\)/);
  assert.match(detailSelect, /ArrowDown/);
  assert.match(detailSelect, /event\.key === "Escape"/);
  assert.match(row, /podcast-detail-episode.*statusStyles.row/);
  assert.match(row, /LibraryEpisodeControlDialog/);
  assert.match(row, /EpisodeAddToListDialog/);
  assert.match(row, /player\.playEpisode/);
  assert.match(listDialog, /contentType = "episode"/);
  assert.match(listDialog, /contentType === "podcast"/);

  assert.match(css, /\.podcast-detail-hero\s*\{[^}]*min-height:\s*353px;[^}]*border-bottom:\s*1px/s);
  assert.match(css, /\.podcast-detail-page\s*\{[^}]*--podcast-detail-hero-primary-gradient:[^}]*rgba\(255, 253, 248, \.94\)[^}]*--podcast-detail-texture-opacity:\s*\.24;[^}]*--podcast-detail-wash-opacity:\s*\.62/s);
  assert.match(css, /html\[data-theme="dark"\] \.podcast-detail-page\s*\{[^}]*rgba\(27, 23, 36, \.94\)[^}]*rgb\(93, 71, 95\)[^}]*rgb\(185, 159, 186\)[^}]*--podcast-detail-texture-opacity:\s*\.15;[^}]*--podcast-detail-wash-opacity:\s*\.78/s);
  assert.match(css, /\.podcast-detail-hero\s*\{[^}]*background:\s*var\(--podcast-detail-hero-primary-gradient\),\s*var\(--podcast-detail-hero-secondary-gradient\)/s);
  assert.match(css, /\.podcast-detail-hero::before\s*\{[^}]*132px 132px repeat/s);
  assert.match(css, /\.podcast-detail-hero::before\s*\{[^}]*background:\s*var\(--podcast-detail-texture-color\);[^}]*opacity:\s*var\(--podcast-detail-texture-opacity\)/s);
  assert.match(css, /\.podcast-detail-hero::after\s*\{[^}]*background:\s*var\(--podcast-detail-hero-primary-gradient\);[^}]*opacity:\s*var\(--podcast-detail-wash-opacity\)/s);
  assert.match(globalThemeCss, /html\[data-theme="dark"\] \.topbar:not\(\.dashboard-topbar\)\s*\{/);
  const darkScrimRule = globalThemeCss.split('}').find(rule => rule.includes('html[data-theme="dark"] .main-stage:not(:has(.episode-topbar)):not(:has(.podcast-detail-topbar)) > .dashboard-scroll-scrim'));
  assert.ok(darkScrimRule?.includes('html[data-theme="dark"] .library-scrollarea > .dashboard-scroll-scrim'));
  assert.match(darkScrimRule, /var\(--surface-muted\) 70%/);
  assert.match(css, /\.podcast-detail-description-toggle\s*\{[^}]*height:\s*20px;[^}]*margin-top:\s*-12px/s);
  assert.match(css, /\.podcast-detail-description\s*\{[^}]*font-size:\s*16px;[^}]*font-weight:\s*400;[^}]*line-height:\s*24px/s);
  assert.match(css, /\.podcast-detail-description\.is-expanded\s*\{[^}]*max-height:\s*480px;[^}]*white-space:\s*pre-wrap/s);
  assert.match(css, /\.podcast-detail-description-toggle\s*\{[^}]*border-radius:\s*4px;[^}]*var\(--text-primary\) 10%[^}]*background-color 150ms/s);
  assert.match(css, /\.podcast-detail-description-toggle:hover\s*\{[^}]*var\(--surface-muted\) 70%/s);
  assert.match(css, /\.podcast-detail-description-toggle:hover svg\s*\{[^}]*scaleX\(1\.5\)/s);
  assert.match(css, /\.podcast-detail-description-toggle\[aria-expanded="true"\]:hover svg\s*\{[^}]*rotate\(180deg\) scaleX\(1\.5\)/s);
  assert.match(css, /\.podcast-detail-description-toggle:active:not\(:disabled\)\s*\{[^}]*opacity:\s*1;[^}]*transform:\s*none/s);
  assert.match(css, /\.podcast-detail-author\s*\{[^}]*color:\s*#8a8492;[^}]*font-size:\s*16px;[^}]*font-weight:\s*400;[^}]*line-height:\s*24px/s);
  assert.match(css, /@media \(max-width:\s*1023px\)[\s\S]*\.podcast-detail-description\s*\{[^}]*font-size:\s*14px;[^}]*line-height:\s*20px/s);
  assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*\.podcast-detail-author svg\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px/s);
  assert.match(css, /\.podcast-detail-actions\s*\{[^}]*position:\s*sticky;[^}]*top:\s*48px;[^}]*height:\s*48px;[^}]*margin:\s*-48px 24px 0/s);
  assert.match(css, /\.podcast-detail-actions button,[\s\S]*background:\s*color-mix\(in srgb, var\(--surface-paper\) 55%, transparent\);[\s\S]*font-weight:\s*500;[\s\S]*white-space:\s*nowrap/s);
  assert.match(css, /\.podcast-detail-actions \.podcast-followed\s*\{[^}]*width:\s*auto/s);
  assert.doesNotMatch(css, /\.podcast-detail-actions \.podcast-followed\s*\{[^}]*border:\s*0/s);
  assert.match(css, /\.podcast-more-menu\s*\{[^}]*top:\s*calc\(100% \+ 4px\);[^}]*left:\s*50%;[^}]*width:\s*240px;[^}]*height:\s*179px/s);
  assert.match(css, /\.podcast-more-menu\[data-state="closed"\][^}]*pointer-events:\s*none;[^}]*podcast-menu-exit 150ms/s);
  assert.match(css, /\.podcast-detail-select-trigger\s*\{[^}]*width:\s*128px/s);
  assert.match(css, /\.podcast-detail-select-listbox\s*\{[^}]*width:\s*130px;[^}]*height:\s*74px/s);
  assert.match(css, /\.podcast-detail-select-listbox button\s*\{[^}]*width:\s*120px;[^}]*height:\s*32px;[^}]*padding:\s*6px 8px 6px 32px/s);
  assert.match(css, /\.podcast-detail-toolbar\s*\{[^}]*height:\s*40px;[^}]*minmax\(276px, 576px\)[^}]*128px 128px 40px/s);
  assert.match(css, /\.podcast-search-submit:disabled\s*\{[^}]*opacity:\s*\.5/s);
  assert.match(css, /\.podcast-search-spinner\s*\{[^}]*podcast-search-spin 1s linear infinite/s);
  assert.match(css, /\.podcast-unfollow-layer\[data-state="closed"\][^}]*pointer-events:\s*auto;[^}]*podcast-unfollow-layer-out 150ms/s);
  assert.match(css, /\.podcast-unfollow-dialog\[data-state="closed"\][^}]*podcast-unfollow-dialog-out 150ms/s);
  assert.match(css, /\.podcast-detail-episode\s*\{[^}]*height:\s*auto/s);
  assert.match(css, /\.podcast-row-main\s*\{[^}]*grid-template-columns:\s*64px/s);
  assert.match(css, /\.podcast-row-more\s*\{[^}]*width:\s*57px;[^}]*align-self:\s*stretch/s);
  assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*\.podcast-detail-hero\s*\{[^}]*min-height:\s*265px/s);
  assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*\.podcast-detail-episode\s*\{[^}]*border:\s*0/s);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.doesNotMatch(css, /body:has\(\.podcast-detail-page\) \.topbar\s*\{[^}]*display:\s*none/s);
  assert.match(matrix, /Hero ring\/overlay layers drifted/);
  assert.match(matrix, /dark Hero gradient drifted/);
  assert.match(matrix, /dark podcast topbar painted an opaque status strip/);
  assert.match(matrix, /dark visual pass caused a mutation/);
  assert.match(matrix, /author leaf typography drifted/);
  assert.match(matrix, /disclosure activation scrolled the Hero/);
  assert.match(matrix, /unassigned Enter activated the description/);
  assert.match(matrix, /unassigned Space activated the description/);
  assert.match(matrix, /Star hover did not change only its background/);
  assert.match(matrix, /expected two custom comboboxes/);
  assert.match(matrix, /podcast More is not centered on its trigger/);
  assert.match(matrix, /installPodcastDetailFixtureRoutes/);
  assert.match(matrix, /audit\.forbiddenRequests\.length !== 0/);
  assert.doesNotMatch(matrix, /fetchJson|UI_LAB_PODCAST_ID/);
  assert.match(fixture, /PODCAST_DETAIL_FIXTURE_ID = 918_273/);
  assert.match(fixture, /page\.route\("\*\*\/api\/\*\*"/);
  assert.match(fixture, /pathname === "\/api\/episodes"/);
  assert.match(fixture, /return fulfillJson\(route, \[\]\)/);
  assert.match(fixture, /pathname === "\/api\/lists"/);
  assert.match(fixture, /Podcast detail matrix rejected/);
});

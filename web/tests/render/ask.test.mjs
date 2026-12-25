import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import { createNextServer } from "../support/next-server.mjs";

const nextServer = createNextServer({ projectRoot: new URL("../../", import.meta.url), port: 3417 });

before(nextServer.start);
after(nextServer.stop);

const render = (pathname) => nextServer.render(pathname);

test("ships a Podwise-aligned Ask welcome, real history, and grounded answer document", async () => {
  const [page, queryPage, queryWorkspace, querySession, resultView, answerMarkdown, historyPage, answerPage, answerWorkspace, answerDocument, composer, sourceDialog, types, shell, layout, css, responsiveCss, baseline, labPackage, shellMatrix, historyMatrix, journeyMatrix] = await Promise.all([
    readFile(new URL("../../app/dashboard/ask/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/q/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-query-workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-query-session.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-result-view.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-answer-markdown.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/history/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/answer/[id]/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/answer/[id]/answer-workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-answer-document.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-composer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-source-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-types.ts", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/ask-workbench.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/responsive-system.css", import.meta.url), "utf8"),
    readFile(new URL("../../../docs/podwise-ask-visual-baseline.md", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/ask-shell-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/ask-history-responsive-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/ask-journey-matrix.mjs", import.meta.url), "utf8"),
  ]);
  const [welcomeSurface, historySurface, querySurface, querySessions] = await Promise.all([
    readFile(new URL("../../app/dashboard/ask/ask-welcome-surface.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-history-surface.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-query-surface.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-query-sessions.ts", import.meta.url), "utf8"),
  ]);
  assert.match(page, /<AskWelcomeSurface/);
  assert.match(historyPage, /<AskHistorySurface/);
  assert.match(queryWorkspace, /<AskQuerySurface/);
  assert.match(querySession, /createAskQuerySessions<number \| null>/);
  const response = await render("/dashboard/ask");
  assert.equal(response.status, 200);
  assert.equal((await render("/dashboard/ask/q?q=example")).status, 200);

  assert.match(page, /startAskQuery\(clean, providerId\)/);
  assert.match(page, /router\.push\(`\/dashboard\/ask\/q\?q=/);
  assert.match(page, /submitting\.current/);
  assert.match(queryPage, /<AskQueryPageClient question=\{question\} \/>/);
  const queryPageClient = await readFile(new URL("../../app/dashboard/ask/q/ask-query-page-client.tsx", import.meta.url), "utf8");
  assert.match(queryPageClient, /<AskQueryWorkspace key=\{question\} question=\{question\}/);
  assert.match(queryPageClient, /MemberOnlyPage/);
  assert.match(queryPage, /AskQueryPageClient/);
  assert.match(querySession, /api<AskAnswer<AskSource>>\("\/api\/ask"/);
  assert.match(querySession, /validateAskResultResponse/);
  assert.match(querySessions, /AbortController/);
  assert.match(querySessions, /currentSession\?\.abort/);
  assert.match(queryWorkspace, /pending \? pending\.promise : savedAnswer/);
  assert.match(queryWorkspace, /\/api\/ai\/runs\?limit=100/);
  assert.match(queryWorkspace, /<AskResultView/);
  assert.match(queryWorkspace, /runId=\{answer\.ai\?\.run_id \?\? null\}/);
  assert.match(querySurface, /<AskQueryLoading/);
  assert.match(queryWorkspace, /cancelAskQuery\(question\)/);
  assert.match(queryWorkspace, /cancelAskQuery\(question\)/);
  assert.match(welcomeSurface, /Discover interesting episodes/);
  assert.match(welcomeSurface, /Try these questions:/);
  assert.match(welcomeSurface, /href="\/dashboard\/ask\/history"/);
  assert.doesNotMatch(page + welcomeSurface, /<AskConversation|ask-chat-toolbar/);
  assert.doesNotMatch(page + welcomeSurface, /ask-workbench-header|ask-welcome-icon|ask-configure-model|ask-history-panel/);
  assert.doesNotMatch(page + welcomeSurface, /Answers use only your faithful transcripts|Faithful local transcripts are retrieved first/);
  assert.match(answerMarkdown, /visit\(tree, "text"/);
  assert.match(answerMarkdown, /parent\.type === "link"/);
  assert.match(answerMarkdown, /defaultUrlTransform/);
  assert.match(answerMarkdown, /remarkGfm/);
  assert.match(answerMarkdown, /onOpenSource\(source, number\)/);
  assert.match(resultView, /<AskSourceDialog/);
  assert.match(resultView, /navigator\.share/);
  assert.match(resultView, /navigator\.clipboard\.writeText\(url\)/);
  assert.match(resultView, /dashboard\/answer\/\$\{encodeURIComponent\(runId\)\}/);
  assert.match(composer, /<input maxLength=\{500\}/);
  assert.match(composer, /Ask a question/);
  assert.match(composer, /disabled=\{loading \|\| question\.trim\(\)\.length < 2\}/);
  assert.doesNotMatch(composer, /textarea|select|Shift\+Enter|AIProvider/);
  assert.match(historyPage, /\/api\/ai\/runs\?limit=100/);
  assert.match(historyPage, /item\.task === "ask" && item\.status === "SUCCEEDED" && item\.question/);
  assert.match(historySurface, /Search question history/);
  assert.match(historySurface, /dashboard\/answer\/\$\{encodeURIComponent\(run\.id\)\}/);
  assert.match(historySurface, /className="ask-history-empty"/);
  assert.match(historySurface, /name="list-x" size=\{32\}/);
  assert.match(answerPage, /<AnswerWorkspace key=\{id\} runId=\{id\}/);
  assert.match(answerWorkspace, /\/api\/ai\/runs\/\$\{encodeURIComponent\(runId\)\}/);
  assert.match(answerWorkspace, /<AskResultView/);
  assert.doesNotMatch(answerWorkspace, /<AskConversation|ask-chat-toolbar/);
  assert.match(answerWorkspace, /api<EpisodeImageResponse>\(`\/api\/episodes\/\$\{episodeId\}`, \{ signal: controller\.signal \}\)/);
  // Guide episodes found only in Apple's directory have no local id to enrich.
  assert.match(answerWorkspace, /podcast_image_url: citation\.podcast_image_url \|\| \(citation\.episode_id != null \? imageByEpisode\.get/);
  assert.match(answerWorkspace, /guide=\{isGuideAnswer\(null, run\?\.prompt_version\)\}/);
  assert.match(answerWorkspace, /run\?\.status !== "SUCCEEDED"/);
  assert.ok(answerDocument.indexOf("ask-answer-sources") < answerDocument.indexOf("ask-answer-body"));
  assert.match(answerDocument, /new ResizeObserver\(measure\)/);
  assert.match(answerDocument, /inert=\{!expanded && index >= previewCount\}/);
  assert.match(answerDocument, /podcast_image_url \? <img/);
  assert.match(answerDocument, /Show more/);
  assert.match(answerDocument, /!expanded && overflowing/);
  assert.match(answerDocument, /<AskAnswerMarkdown/);
  assert.match(answerDocument, /ask-answer-footer/);
  assert.match(answerDocument, /sourceTimeLabel/);
  assert.match(answerDocument, /useDashboardScrollChrome/);
  assert.match(answerDocument, /kind: "ask" as const/);
  assert.match(answerDocument, /<h1 ref=\{questionRef\}>/);
  assert.match(answerDocument, /className="ask-answer-mark" src="\/brand-mark\.svg"/);
  assert.match(types, /export type AIRun/);
  assert.match(types, /export type AIRunDetail/);
  assert.match(shell, /const isAskHistory = pathname === "\/dashboard\/ask\/history"/);
  assert.match(shell, /const isAskQuestion = pathname === "\/dashboard\/ask\/q"/);
  assert.match(shell, /const isAnswerRoute = pathname\.startsWith\("\/dashboard\/answer\/"\)/);
  assert.match(shell, /const isAskPageRoute = pathname\.startsWith\("\/dashboard\/ask"\)/);
  assert.match(shell, /isDiscoveryPage \|\| isEpisodeWorkspace \|\| isAskHistory \|\| isAskQuestion \|\| isAnswerRoute/);
  assert.match(shell, /className="topbar-feedback" icon="feedback-share"/);
  assert.match(shell, /className="topbar-add-content" href="\/dashboard\/new" icon="plus"/);
  assert.doesNotMatch(shell, /ask-feedback|ask-find-more|ask-add-content/);
  assert.match(sourceDialog, /<dialog/);
  assert.match(sourceDialog, /showModal/);
  assert.match(sourceDialog, /addEventListener\("cancel"/);
  assert.doesNotMatch(sourceDialog, /addEventListener\("close"/);
  assert.match(sourceDialog, /returnFocusRef/);
  assert.match(sourceDialog, /target\?\.isConnected/);
  assert.match(sourceDialog, /target\.focus\(\)/);
  assert.match(sourceDialog, /ask-source-excerpt/);
  assert.match(sourceDialog, /onPlay\(source\)/);
  assert.match(sourceDialog, /source\.episode_id/);
  assert.match(page, /api<AIProvider\[]>\([\s\S]*validateAIProviderSettingsList/);
  assert.match(layout, /import "\.\/ask-workbench\.css"/);
  assert.match(css, /\.page-frame:has\(\.ask-workbench\),\s*\.page-frame:has\(\.ask-history-page\),\s*\.page-frame:has\(\.ask-answer-stage\)\s*\{[^}]*width:\s*100%;[^}]*margin:\s*0;[^}]*padding:\s*0;/s);
  assert.match(css, /\.ask-workbench\s*\{[^}]*display:\s*flow-root;[^}]*min-height:\s*calc\(100dvh - 48px\)/s);
  assert.match(css, /\.ask-welcome\s*\{[^}]*width:\s*calc\(100% - 48px\);[^}]*min-height:\s*calc\(var\(--ask-viewport-height, 100dvh\) - 80px\)/s);
  assert.match(responsiveCss, /\.page-frame:has\(\.ask-workbench\)\s*\{[^}]*padding-bottom:\s*0/s);
  assert.match(css, /body:has\(\.global-player\) \.ask-welcome\s*\{[^}]*min-height:\s*calc\(var\(--ask-viewport-height, 100dvh\) - 144px\)/s);
  assert.match(css, /body:has\(\.global-player\) \.ask-sticky-composer/);
  assert.doesNotMatch(css, /\.app-shell:has\(\.global-player\)/);
  assert.match(css, /@media \(max-width:\s*1023px\)[\s\S]*?\.ask-welcome h1\s*\{[^}]*font-size:\s*20px;[^}]*line-height:\s*32\.5px;[^}]*\}[\s\S]*?\.ask-suggestion-list button\s*\{[^}]*font-size:\s*14px;[^}]*line-height:\s*20px;/s);
  assert.match(css, /\.ask-composer input\s*\{[^}]*width:\s*70%;[^}]*height:\s*40px;[^}]*border-radius:\s*6px/s);
  assert.match(css, /\.ask-composer input:focus-visible\s*\{[^}]*border-color:\s*var\(--purple\);[^}]*0 0 0 2px/s);
  assert.match(css, /\.ask-send-button:disabled\s*\{[^}]*opacity:\s*\.5;[^}]*pointer-events:\s*none/s);
  assert.match(css, /\.ask-suggestion-list button:hover span\s*\{[^}]*color:/s);
  assert.match(css, /\.ask-history-link:hover\s*\{[^}]*background:\s*var\(--surface-muted\)/s);
  assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*\.ask-composer\s*\{[^}]*flex-direction:\s*column/s);
  assert.match(css, /\.ask-sticky-composer\s*\{[^}]*position:\s*fixed/s);
  assert.match(css, /\.ask-history-page\s*\{[^}]*display:\s*flex;[^}]*width:\s*calc\(100% - 48px\);[^}]*gap:\s*16px/s);
  assert.match(css, /\.ask-history-search > span\s*\{[^}]*width:\s*min\(576px, calc\(100% - 48px\)\);[^}]*max-width:\s*576px;[^}]*flex:\s*0 1 576px/s);
  assert.match(css, /\.ask-history-results:has\(\.ask-history-empty\)\s*\{[^}]*margin-top:\s*0;[^}]*padding-inline:\s*0/s);
  assert.match(css, /\.ask-history-empty\s*\{[^}]*gap:\s*16px;[^}]*margin:\s*80px 0 40px/s);
  assert.match(css, /\.ask-history-empty \.ask-history-status\s*\{[^}]*color:\s*var\(--ink\);[^}]*font-size:\s*16px;[^}]*line-height:\s*24px/s);
  assert.match(css, /\.ask-answer-document\s*\{[^}]*width:\s*min\(672px, 100%\);[^}]*padding-top:\s*16px/s);
  assert.match(css, /\.ask-answer-source-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);[^}]*gap:\s*8px/s);
  assert.match(css, /\.ask-answer-source-card\s*\{[^}]*min-height:\s*90px;[^}]*border-radius:\s*4px/s);
  assert.match(css, /\.ask-answer-status-spinner\s*\{[^}]*border-top-color:\s*var\(--purple\)/s);
  assert.match(css, /\.ask-answer-mark\s*\{[^}]*width:\s*20px;[^}]*border-radius:\s*5px/s);
  assert.match(css, /\.ask-answer-document-copy button\s*\{[^}]*border-radius:\s*50%/s);
  assert.match(css, /\.ask-answer-document-copy :is\(ul, ol\)\s*\{[^}]*list-style:\s*revert/s, "answer lists keep their bullets");
  assert.match(css, /\.ask-answer-related\s*\{[^}]*margin-top:\s*32px/s);
  assert.match(responsiveCss, /\.page-frame:has\(\.ask-answer-stage\)\s*\{[^}]*padding-bottom:\s*0/s);
  assert.match(css, /\.ask-answer-source-episode img,[\s\S]*width:\s*40px;[^}]*height:\s*40px/s);
  assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*\.ask-answer-source-grid\s*\{[^}]*grid-template-columns:\s*1fr/s);
  assert.match(css, /\.ask-answer-share:focus-visible,[\s\S]*outline:\s*2px solid var\(--purple\)/s);
  assert.doesNotMatch(css, /ask-workbench-header|ask-history-panel|ask-configure-model|ask-model-control/);
  assert.match(baseline, /hover.*pointer-down.*activated\/selected\/open.*退出/);
  assert.match(baseline, /鼠标移出.*再次点击.*外部点击.*Escape/);
  assert.match(labPackage, /"ask-shell-matrix": "node scripts\/ask-shell-matrix\.mjs"/);
  assert.match(labPackage, /"ask-history-responsive-matrix": "node scripts\/ask-history-responsive-matrix\.mjs"/);
  assert.match(labPackage, /"ask-journey-matrix": "node scripts\/ask-journey-matrix\.mjs"/);
  assert.match(journeyMatrix, /viewports = \[\[320, 720\], \[390, 844\], \[768, 900\], \[1024, 900\], \[1440, 900\]\]/);
  assert.match(journeyMatrix, /await page\.reload\(\)[\s\S]*posts, 1/);
  assert.match(journeyMatrix, /dialogState\.width, width/);
  assert.match(shellMatrix, /phone-320[\s\S]*phone-390[\s\S]*tablet-768[\s\S]*desktop-1024[\s\S]*desktop-1440/s);
  assert.match(shellMatrix, /visualViewport[\s\S]*pageWideFixedOrSticky[\s\S]*unexpected mutation requests/s);
  assert.match(shellMatrix, /verticalScroll[\s\S]*welcome has[\s\S]*user scroll moved a page that should fit one viewport/s);
  assert.match(shellMatrix, /page\.route\("\*\*\/api\/episodes\*\*"/);
  assert.match(shellMatrix, /searchParams\.get\("state"\)/);
  assert.match(historyMatrix, /phone-320[\s\S]*phone-390[\s\S]*tablet-768[\s\S]*desktop-1024[\s\S]*desktop-1440/s);
  assert.match(historyMatrix, /visualViewport[\s\S]*ask-history-empty[\s\S]*unexpected mutation requests/s);
  assert.match(css, /@media \(max-width: 639px\)/);
  assert.match(css, /@media \(max-width: 360px\)/);
});

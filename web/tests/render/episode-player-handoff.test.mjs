import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("keeps Episode Chat in the current episode instead of navigating to global Ask", async () => {
  const [workspace, playerHandoff, workspaceProjection, chat, css, rootLayout, episodeLayout, matrix, labPackage, nextConfig, chatHook, chatApi] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-player-handoff.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-workspace-projection.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-chat.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/episode-chat.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-chat-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../next.config.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-chat.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-chat-api.ts", import.meta.url), "utf8"),
  ]);

  assert.match(workspace, /import \{ EpisodeChat \} from "\.\/episode-chat"/);
  assert.match(workspaceProjection, /episodeChatReady: Boolean\([\s\S]*?quality\.has_corrected && detail\.sentences\.length > 0/);
  assert.match(workspace, /\{episodeChatReady && !guest && !betaReadOnly \? <EpisodeChat[\s\S]*?episodeId=\{episodeId\}[\s\S]*?providerId=\{aiProviderId\}[\s\S]*?onLocate=\{locateTranscript\}[\s\S]*?\/> : null\}/s);
  assert.doesNotMatch(chat, /onSeek/);
  assert.doesNotMatch(workspace, /player\.current\?\.id === episodeId \? <EpisodeChat/);
  assert.doesNotMatch(workspace, /<Link className="episode-ask-fab" href="\/dashboard\/ask"/);
  assert.match(chat, /className="episode-ask-fab"[\s\S]*?aria-controls="episode-chat-panel"/s);
  assert.match(chat, /id="episode-chat-panel"/);
  assert.match(chat, /role="dialog"/);
  assert.match(chatHook, /episode_id:\s*episodeId/);
  assert.match(chatApi, /\/api\/ask\/stream/);
  assert.match(chatApi, /validateAskResultResponse<AskAnswer>/);
  assert.match(chatHook, /streamEpisodeAnswer/);
  const answerFormat = await readFile(new URL("../../app/dashboard/episodes/[id]/episode-chat-answer-format.ts", import.meta.url), "utf8");
  assert.match(answerFormat, /type AnswerBlock/);
  assert.match(chat, /episodeAnswerBlocks\(result.answer\)/);
  assert.match(chat, /block\.level <= 3/);
  assert.match(chat, /data-time=\{Math\.round\(citation\.start_seconds\)\}/);
  assert.match(chat, /onClick=\{\(\) => onLocate\(citation\.start_seconds\)\}/);
  assert.doesNotMatch(chat, /onClick=\{\(\) => onSeek\(citation\.start_seconds\)\}/);
  assert.match(chat, /<strong key=\{`\$\{match\.index\}-strong`\}>\{match\[3\]\}<\/strong>/);
  assert.match(chat, /ask\(failedQuestion, \{ appendUser: false \}\)/);
  assert.match(chat, /clearCancelRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(chat, /Math\.min\(composer\.scrollHeight, 112\)/);
  assert.match(chat, /event\.key === "Enter" && !event\.shiftKey/);
  assert.match(chatHook, /abortRef\.current\?\.abort\(\)/);
  assert.match(chat, /className="episode-chat-error" role="alert"/);
  assert.match(chat, /className="episode-chat-thinking" role="status"/);
  assert.match(css, /\.episode-chat-panel\s*\{[^}]*right:\s*16px;[^}]*bottom:\s*64px;[^}]*width:\s*672px;[^}]*min-height:\s*298px/s);
  assert.match(css, /\.episode-chat-citation\s*\{[^}]*border-radius:\s*999px;[^}]*padding:\s*2px 4px;[^}]*font-size:\s*14px/s);
  assert.match(css, /\.episode-chat-answer-copy h3\s*\{[^}]*font-size:\s*20px;[^}]*line-height:\s*30px/s);
  assert.match(css, /animation:\s*episode-chat-enter 150ms ease/);
  assert.match(css, /\.episode-ask-fab\s*\{[^}]*z-index:\s*calc\(var\(--z-player\) \+ 1\)/s);
  assert.match(css, /@media \(max-width:\s*1023px\)[\s\S]*?body:has\(\.expanded-player\) \.episode-ask-fab,[\s\S]*?\.episode-ask-fab\s*\{[^}]*z-index:\s*calc\(var\(--z-player\) - 1\)/s);
  assert.match(css, /:has\(\.episode-layout\.is-split\):not\(:has\(\.expanded-player, \.compact-youtube-player:not\(\.is-hidden\)\)\) \.episode-ask-fab/);
  assert.match(css, /@media \(max-width:\s*1023px\)[\s\S]*?\.episode-chat-panel\s*\{[^}]*inset:\s*var\(--app-safe-top, 0px\) 0 auto;[^}]*width:\s*100%;[^}]*min-height:\s*min\(290px, var\(--chat-available-height\)\)/s);
  assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*?\.episode-chat-panel\s*\{[^}]*min-height:\s*min\(310px, var\(--chat-available-height\)\)/s);
  assert.match(css, /@media \(max-width:\s*360px\)[\s\S]*?\.episode-chat-panel\s*\{[^}]*min-height:\s*min\(302px, var\(--chat-available-height\)\)/s);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /\.episode-chat-panel \.episode-chat-composer-shell textarea:focus-visible\s*\{[^}]*outline:\s*none;[^}]*outline-offset:\s*0;[^}]*box-shadow:\s*none/s);
  assert.doesNotMatch(rootLayout, /episode-(?:transcript|chat)\.css/);
  assert.match(episodeLayout, /episode-transcript\.css[\s\S]*episode-chat\.css/);
  assert.match(labPackage, /"episode-chat-matrix": "node scripts\/episode-chat-matrix\.mjs"/);
  assert.match(matrix, /phone-320/);
  assert.match(matrix, /desktop outside click dismissed the panel/);
  assert.match(matrix, /Retry duplicated the user message/);
  assert.match(matrix, /request was not scoped to episode/);
  assert.match(matrix, /Episode AI trigger does not own its center hit target/);
  assert.match(matrix, /Episode AI trigger is missing before playback/);
  assert.match(matrix, /Episode AI trigger moved when the player appeared/);
  assert.match(matrix, /focused textarea rendered a square outline/);
  assert.match(matrix, /outer violet composer capsule was lost/);
  assert.match(matrix, /reduced motion still animates/);
  const locateFunction = /const locateTranscript = useCallback\(\s*\(seconds\?: number \| null, anchor\?: HTMLElement \| null\) => \{([\s\S]*?)\n\s{4}\},\n\s{4}\[detail, requestTranscriptLocate, selectWorkspaceMode, selectWorkspaceTab\],\n\s{2}\);/.exec(playerHandoff);
  assert.ok(locateFunction, "player handoff locateTranscript callback is missing");
  assert.match(locateFunction[1], /Number\.isFinite\(seconds\)[\s\S]*?seconds < 0/);
  assert.match(locateFunction[1], /requestTranscriptLocate\(seconds\)/);
  assert.match(locateFunction[1], /selectWorkspaceMode\("transcript", anchor\)/);
  assert.doesNotMatch(locateFunction[1], /playEpisode|player\.seek|\.play\(/);
  assert.match(nextConfig, /devIndicators:\s*false/);
});

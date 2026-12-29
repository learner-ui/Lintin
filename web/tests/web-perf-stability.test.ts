import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
// @ts-expect-error Node strip-types requires explicit extensions.
import { createPlayerClockStore } from "../features/player/player-clock-store.ts";
// @ts-expect-error Node strip-types requires explicit extensions.
import { createShellCreditsStore, type CreditBalance } from "../features/accounts/credits.ts";
// @ts-expect-error Node strip-types requires explicit extensions.
import { processingPollDelayMs, startVisibilityAwarePoll, type VisibilitySource } from "../app/dashboard/episodes/[id]/episode-processing-poll.ts";

test("player clock store notifies subscribers only when playback time changes", () => {
  const store = createPlayerClockStore(0);
  const observed: number[] = [];
  const unsubscribe = store.subscribe(() => observed.push(store.getTime()));

  store.setTime(0);
  assert.deepEqual(observed, []);

  store.setTime(1.25);
  store.setTime(1.25);
  store.setTime(2.5);
  assert.deepEqual(observed, [1.25, 2.5]);

  unsubscribe();
  store.setTime(5);
  assert.deepEqual(observed, [1.25, 2.5]);
  assert.equal(store.getTime(), 5);
});

test("shell credits store uses a fresh AbortController per fetch, honors staleness TTL, and isolates account scopes", async () => {
  let now = 1_000;
  const signals: AbortSignal[] = [];
  const sample = (balance: number): CreditBalance => ({
    user_id: 1,
    balance,
    total_earned: balance,
    total_spent: 0,
    last_checkin_date: null,
    checked_in_today: false,
  });

  const store = createShellCreditsStore(30_000, () => now);
  const snapshots: Array<CreditBalance | null> = [];
  let nextBalance = 100;
  const fetcher = async (signal: AbortSignal) => {
    signals.push(signal);
    assert.equal(signal.aborted, false, "must pass a fresh non-aborted signal");
    return sample(nextBalance);
  };

  await store.load("account:alice@example.com", fetcher, (value) => { snapshots.push(value); });
  assert.equal(signals.length, 1);
  assert.equal(snapshots.at(-1)?.balance, 100);

  // Route remount within 30s reuses cached credits without firing another request.
  now = 15_000;
  nextBalance = 200;
  await store.load("account:alice@example.com", fetcher, (value) => { snapshots.push(value); });
  assert.equal(signals.length, 1);
  assert.equal(snapshots.at(-1)?.balance, 100);

  // Unmount aborts any in-flight controller; subsequent credits-updated force refresh creates a brand-new controller.
  store.abortInFlight();
  store.invalidate();
  await store.load("account:alice@example.com", fetcher, (value) => { snapshots.push(value); }, true);
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  assert.equal(snapshots.at(-1)?.balance, 200);

  // Switching account scope never reads the previous user's cached balance.
  nextBalance = 50;
  await store.load("account:bob@example.com", fetcher, (value) => { snapshots.push(value); });
  assert.equal(signals.length, 3);
  assert.equal(snapshots.at(-1)?.balance, 50);
});

test("processing poll pauses while hidden, resumes immediately when visible, and backs off 1.5s -> 3s -> 5s", async () => {
  assert.equal(processingPollDelayMs(0), 1500);
  assert.equal(processingPollDelayMs(29_999), 1500);
  assert.equal(processingPollDelayMs(30_000), 3000);
  assert.equal(processingPollDelayMs(89_999), 3000);
  assert.equal(processingPollDelayMs(90_000), 5000);

  let now = 0;
  let state: DocumentVisibilityState = "hidden";
  const listeners = new Set<() => void>();
  const doc: VisibilitySource = {
    get visibilityState() { return state; },
    addEventListener(_type, listener) { listeners.add(listener); },
    removeEventListener(_type, listener) { listeners.delete(listener); },
  };
  const scheduled: Array<{ delay: number; run: () => void; cleared: boolean }> = [];
  const fakeSetTimer = ((fn: () => void, delay?: number) => {
    const entry = { delay: Number(delay ?? 0), run: fn, cleared: false };
    scheduled.push(entry);
    return entry as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  const fakeClearTimer = ((handle: ReturnType<typeof setTimeout>) => {
    if (handle) (handle as unknown as { cleared: boolean }).cleared = true;
  }) as typeof clearTimeout;

  let steps = 0;
  let keepPolling = true;
  const stop = startVisibilityAwarePoll({
    aborted: () => false,
    doc,
    now: () => now,
    setTimer: fakeSetTimer,
    clearTimer: fakeClearTimer,
    step: async () => {
      steps += 1;
      return keepPolling;
    },
  });

  // Hidden on mount: zero initial requests.
  assert.equal(steps, 0);
  assert.equal(scheduled.length, 0);

  // Becoming visible triggers an immediate poll and schedules 1500ms at t=0.
  state = "visible";
  listeners.forEach((fn) => fn());
  await Promise.resolve();
  assert.equal(steps, 1);
  assert.equal(scheduled.at(-1)?.delay, 1500);

  // Hiding clears the pending timer so background tabs do not poll.
  state = "hidden";
  listeners.forEach((fn) => fn());
  assert.equal(scheduled.at(-1)?.cleared, true);

  // Returning at t=40s polls immediately and backs off to 3000ms.
  now = 40_000;
  state = "visible";
  listeners.forEach((fn) => fn());
  await Promise.resolve();
  assert.equal(steps, 2);
  assert.equal(scheduled.at(-1)?.delay, 3000);

  // At t=95s, interval backs off to 5000ms, then stops cleanly once job finishes.
  now = 95_000;
  scheduled.at(-1)?.run();
  await Promise.resolve();
  assert.equal(steps, 3);
  assert.equal(scheduled.at(-1)?.delay, 5000);

  keepPolling = false;
  scheduled.at(-1)?.run();
  await Promise.resolve();
  assert.equal(steps, 4);

  stop();
  assert.equal(listeners.size, 0);
});

test("keeps PlayerControlContext isolated from 4Hz currentTime ticks and lazy-loads PodcastMindmap", async () => {
  const [provider, workspaceContent, webShell, libraryRow, podcastRow] = await Promise.all([
    readFile(new URL("../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/episodes/[id]/episode-workspace-content.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/WebShell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/episodes/library-episode-row.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/podcasts/[id]/podcast-episode-row.tsx", import.meta.url), "utf8"),
  ]);

  const controlMemo = provider.match(/const controlValue = useMemo<PlayerControlContextValue>\([\s\S]*?\n {2}\}\), \[([^\]]+)\]\);/);
  assert.ok(controlMemo, "PlayerProvider must memoize PlayerControlContextValue");
  assert.doesNotMatch(controlMemo[1], /\bcurrentTime\b/);
  assert.match(provider, /export function usePlayerControl\(\)/);
  assert.match(provider, /if \(control\) return control;\s*const fallback = use\(PlayerContext\);/);

  assert.match(webShell, /usePlayerControl\(\)/);
  assert.match(libraryRow, /usePlayerControl\(\)/);
  assert.match(libraryRow, /useEpisodeLivePlayback\(episode\.id\)/);
  assert.match(podcastRow, /usePlayerControl\(\)/);
  assert.match(podcastRow, /useEpisodeLivePlayback\(episode\.id\)/);

  assert.match(workspaceContent, /const PodcastMindmap = lazy\(\(\) =>/);
  assert.match(workspaceContent, /<Suspense fallback=\{null\}><PodcastMindmap/);
  assert.doesNotMatch(workspaceContent, /next\/dynamic/);
});

test("decouples episode workspace, offline screen, projection, and hotkeys from 4Hz currentTime ticks", async () => {
  const [
    provider,
    hotkeys,
    workspace,
    playerHandoff,
    sidePanels,
    header,
    projection,
    navigationState,
    offlineEpisode,
  ] = await Promise.all([
    readFile(new URL("../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../features/player/use-player-hotkeys.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/episodes/[id]/use-episode-player-handoff.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/episodes/[id]/episode-workspace-side-panels.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/episodes/[id]/episode-workspace-header.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/episodes/[id]/use-episode-workspace-projection.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/episodes/[id]/use-workspace-navigation-state.ts", import.meta.url), "utf8"),
    readFile(new URL("../features/offline/browser-offline-episode.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(workspace, /usePlayerControl\(\)/);
  assert.doesNotMatch(workspace, /\busePlayer\(\)/);
  assert.match(playerHandoff, /usePlayerControl\(\)/);
  assert.doesNotMatch(playerHandoff, /\busePlayer\(\)/);
  assert.match(sidePanels, /usePlayerControl\(\)/);
  assert.doesNotMatch(sidePanels, /\busePlayer\(\)/);
  assert.match(offlineEpisode, /usePlayerControl\(\)/);
  assert.doesNotMatch(offlineEpisode, /\busePlayer\(\)/);

  assert.match(provider, /usePlayerHotkeys\(\{[\s\S]*?getCurrentTime:\s*clockStore\.getTime/);
  const hotkeysEffectDeps = hotkeys.match(/useEffect\(\(\) => \{[\s\S]*?\n {2}\}, \[([^\]]+)\]\);/);
  assert.ok(hotkeysEffectDeps, "usePlayerHotkeys must register listeners inside useEffect");
  assert.doesNotMatch(hotkeysEffectDeps[1], /\bcurrentTime\b/);
  assert.match(hotkeysEffectDeps[1], /\bgetCurrentTime\b/);

  const projectionMemoDeps = projection.match(/return useMemo\(\(\) => \{[\s\S]*?\n {2}\}, \[([^\]]+)\]\);/);
  assert.ok(projectionMemoDeps, "useEpisodeWorkspaceProjection must memoize workspace projections");
  assert.doesNotMatch(projectionMemoDeps[1], /\bactiveTime\b/);
  assert.doesNotMatch(projectionMemoDeps[1], /\bplayerCurrentTime\b/);

  assert.match(header, /useEpisodeLivePlayback\(/);
  assert.match(sidePanels, /useEpisodeLivePlayback\(episodeId\)/);
  assert.match(navigationState, /getActiveTime\?: \(\) => number/);
  assert.match(navigationState, /getActiveTime \? getActiveTime\(\) : initialActiveTime/);
});

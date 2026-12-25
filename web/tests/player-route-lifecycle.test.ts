import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { buildPlayerTranscriptDestination, isEpisodeDetailPathname, PLAYER_TRANSCRIPT_SPLIT_MEDIA_QUERY, shouldCollapsePlayerOnEpisodeEntry } from "../features/player/player-route-lifecycle.ts";

test("recognizes only positive numeric episode detail paths", () => {
  assert.equal(isEpisodeDetailPathname("/dashboard/episodes/3963"), true);
  assert.equal(isEpisodeDetailPathname("/dashboard/episodes/3963/"), true);
  assert.equal(isEpisodeDetailPathname("/dashboard/episodes"), false);
  assert.equal(isEpisodeDetailPathname("/dashboard/episodes/upload"), false);
  assert.equal(isEpisodeDetailPathname("/dashboard/episodes/0"), false);
  assert.equal(isEpisodeDetailPathname("/dashboard/podcasts/3963"), false);
});

test("collapses only when a navigation enters episode detail from outside", () => {
  assert.equal(
    shouldCollapsePlayerOnEpisodeEntry(
      "/dashboard/home",
      "/dashboard/episodes/3963",
    ),
    true,
  );
  assert.equal(
    shouldCollapsePlayerOnEpisodeEntry(
      "/dashboard/episodes",
      "/dashboard/episodes/3963",
    ),
    true,
  );
  assert.equal(
    shouldCollapsePlayerOnEpisodeEntry(
      "/dashboard/episodes/3963",
      "/dashboard/episodes/4255",
    ),
    false,
  );
  assert.equal(
    shouldCollapsePlayerOnEpisodeEntry(
      "/dashboard/episodes/3963",
      "/dashboard/episodes/3963",
    ),
    false,
  );
  assert.equal(
    shouldCollapsePlayerOnEpisodeEntry(null, "/dashboard/episodes/3963"),
    false,
  );
  assert.equal(
    shouldCollapsePlayerOnEpisodeEntry(
      "/dashboard/episodes/3963",
      "/dashboard/home",
    ),
    false,
  );
});

test("routes player Transcript to the normal tab below the desktop breakpoint", () => {
  const destination = buildPlayerTranscriptDestination({
    currentHref: "http://127.0.0.1:3000/dashboard/episodes/4255?layout=transcript&tab=shownotes&t=10&source=player",
    episodeId: 4257,
    seconds: 61.304022,
    useSplitLayout: false,
  });
  const url = new URL(destination, "http://127.0.0.1:3000");

  assert.equal(PLAYER_TRANSCRIPT_SPLIT_MEDIA_QUERY, "(min-width: 1024px)");
  assert.equal(url.pathname, "/dashboard/episodes/4257");
  assert.equal(url.searchParams.get("tab"), "transcript");
  assert.equal(url.searchParams.has("layout"), false);
  assert.equal(url.searchParams.has("t"), false);
  assert.equal(url.searchParams.get("locate"), "61.304022");
  assert.equal(url.searchParams.get("source"), "player");
});

test("routes player Transcript to the split layout at the desktop breakpoint", () => {
  const destination = buildPlayerTranscriptDestination({
    currentHref: "http://127.0.0.1:3000/dashboard/episodes/4255?tab=transcript&t=10",
    episodeId: 4255,
    seconds: 0,
    useSplitLayout: true,
  });
  const url = new URL(destination, "http://127.0.0.1:3000");

  assert.equal(url.pathname, "/dashboard/episodes/4255");
  assert.equal(url.searchParams.get("layout"), "transcript");
  assert.equal(url.searchParams.has("tab"), false);
  assert.equal(url.searchParams.has("t"), false);
  assert.equal(url.searchParams.has("locate"), false);
});

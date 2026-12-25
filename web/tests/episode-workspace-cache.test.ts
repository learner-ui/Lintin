import assert from "node:assert/strict";
import test from "node:test";
import type { EpisodeDetail } from "../app/dashboard/episodes/[id]/episode-types";
// @ts-expect-error Node's type-stripping loader requires the TypeScript extension.
import { readEpisodeWorkspaceCache, rememberEpisodeWorkspace, forgetEpisodeWorkspace, updateEpisodeWorkspaceSnapshot } from "../app/dashboard/episodes/[id]/episode-workspace-cache.ts";

const detail = (id: number, ready = true) => ({ episode: { id }, quality: { workspace_ready: ready } }) as EpisodeDetail;
test("bounded display snapshots expire and unprocessed responses invalidate old content", () => {
  for (let id = 1; id <= 5; id++) rememberEpisodeWorkspace(detail(id), 100);
  assert.equal(readEpisodeWorkspaceCache(1, 101), null);
  assert.equal(readEpisodeWorkspaceCache(2, 300099)?.episode.id, 2);
  assert.equal(readEpisodeWorkspaceCache(2, 300100), null);
  rememberEpisodeWorkspace(detail(3, false), 200);
  assert.equal(readEpisodeWorkspaceCache(3, 201), null);
  forgetEpisodeWorkspace(4);
  assert.equal(readEpisodeWorkspaceCache(4, 201), null);
});
test("local edits update a snapshot without extending response freshness", () => {
  rememberEpisodeWorkspace(detail(10), 100);
  const edited = { ...detail(10), title: "edited" };
  updateEpisodeWorkspaceSnapshot(edited);
  assert.equal(readEpisodeWorkspaceCache(10, 200)?.title, "edited");
  assert.equal(readEpisodeWorkspaceCache(10, 300100), null);
  updateEpisodeWorkspaceSnapshot(edited);
  assert.equal(readEpisodeWorkspaceCache(10, 300101), null);
});

test("account snapshots never cross identity or guest scope", () => {
  rememberEpisodeWorkspace(detail(11), 100, "2:original");
  assert.equal(readEpisodeWorkspaceCache(11, 101, "2:original")?.episode.id, 11);
  for (const scope of ["guest", "3:other", "2:recreated", "local"]) {
    assert.equal(readEpisodeWorkspaceCache(11, 101, scope), null);
  }
});

import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { clearPlayerQueue, fetchPlayerQueue, isEpisodeInPlayerQueue, orderQueueForPersistence, persistPlayNowQueue, persistQueueOrder, queueTimeLabel, removePlayerQueueEpisode, saveQueueAsList } from "../features/player/player-queue-api.ts";
import type { PlayerEpisode } from "../features/player/player-types";

function episode(id: number, kind: "audio" | "youtube" = "audio"): PlayerEpisode {
  return {
    id,
    title: "Episode " + id,
    podcastTitle: "Test podcast",
    media: { kind },
  };
}

test("current including paused/restored is in queue independently of explicit upcoming", () => {
  assert.equal(isEpisodeInPlayerQueue(1, episode(1), []), true);
  assert.equal(isEpisodeInPlayerQueue(2, episode(1), [episode(2)]), true);
  assert.equal(isEpisodeInPlayerQueue(3, episode(1), [episode(2)]), false);
  assert.equal(isEpisodeInPlayerQueue(1, null, []), false);
});

test("Play Now retains previous current and upcoming, persists selection first without duplicates", async () => {
  let ids = [3, 4];
  const writes: number[] = [];
  const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    if (init?.method === "PUT") {
      const id = Number(path.split("/")[3]);
      assert.deepEqual(JSON.parse(String(init.body)), { queued: true, queue_action: "next" });
      writes.push(id);
      ids = [id, ...ids.filter(value => value !== id)];
      return {} as T;
    }
    return ids.map(id => ({ id, title: `Episode ${id}`, podcast_title: "Test" })) as T;
  };
  assert.deepEqual((await persistPlayNowQueue(request, episode(2), episode(1))).map(e => e.id), [2, 1, 3, 4]);
  assert.deepEqual(writes, [1, 2]);
  await persistPlayNowQueue(request, episode(2), episode(2));
  assert.deepEqual(writes, [1, 2]);
  assert.deepEqual((await persistPlayNowQueue(request, episode(3), episode(2))).map(e => e.id), [3, 2, 1, 4]);
});

test("Play Now persistence failures reject instead of reporting saved queue", async () => {
  await assert.rejects(persistPlayNowQueue(async () => { throw new Error("offline"); }, episode(2), null), /offline/);
});

test("maps queue DTOs without importing UI component types", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ path: string; method: string }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ path: String(input), method: init?.method || "GET" });
    return new Response(JSON.stringify([{
      id: 42,
      title: "Remote episode",
      podcast_title: "Remote podcast",
      podcast_image_url: "https://example.test/cover.jpg",
      duration_seconds: 120,
      play_position_seconds: 82,
      media: { kind: "youtube", source_url: "https://youtu.be/demo", youtube_video_id: "demo" },
    }]), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    assert.deepEqual(await fetchPlayerQueue(async (path, init) => {
      return (await globalThis.fetch(path, init)).json();
    }), [{
      id: 42,
      title: "Remote episode",
      podcastTitle: "Remote podcast",
      imageUrl: "https://example.test/cover.jpg",
      durationSeconds: 120,
      playPositionSeconds: 82,
      media: { kind: "youtube", sourceUrl: "https://youtu.be/demo", youtubeVideoId: "demo" },
    }]);
    assert.equal(requests[0]?.path, "/api/episodes?state=queued&sort=newest&limit=100");
    assert.equal(requests[0]?.method, "GET");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("queue timestamps retain saved position and pad short times", () => {
  assert.equal(queueTimeLabel(82), "01:22");
  assert.equal(queueTimeLabel(8858), "2:27:38");
  assert.equal(queueTimeLabel(663), "11:03");
  for (const value of [null, undefined, 0, -1, NaN, Infinity]) assert.equal(queueTimeLabel(value), "00:00");
});

test("removing one queue item updates only its membership and propagates failure", async () => {
  const writes: unknown[] = [];
  await removePlayerQueueEpisode(async <T>(path: string, init?: RequestInit) => {
    writes.push({ path, method: init?.method, body: JSON.parse(String(init?.body)) });
    return {} as T;
  }, 23);
  assert.deepEqual(writes, [{ path: "/api/episodes/23/state", method: "PUT", body: { queued: false } }]);
  await assert.rejects(removePlayerQueueEpisode(async () => { throw new Error("offline"); }, 23), /offline/);
});

test("keeps the current episode first when persisting a reordered queue", () => {
  const current = episode(1);
  const queue = [current, episode(2), episode(3)];
  assert.deepEqual(orderQueueForPersistence([episode(3), episode(2)], current, queue).map((item) => item.id), [1, 3, 2]);
  assert.deepEqual(orderQueueForPersistence([episode(3), episode(2)], null, queue).map((item) => item.id), [3, 2]);
});

test("persists queue actions through same-origin API calls and tolerates duplicate list names", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ path: string; method: string; body: string }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ path: String(input), method: init?.method || "GET", body: String(init?.body || "") });
    const status = requests.length === 1 ? 409 : 200;
    return new Response(status === 409 ? JSON.stringify({ detail: "already exists" }) : "{}", {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const request = async <T>(path: string, init?: RequestInit): Promise<T> => (
      (await globalThis.fetch(path, init)).json() as Promise<T>
    );
    await saveQueueAsList(request, "Queue", [episode(2), episode(3)]);
    await persistQueueOrder(request, [episode(3), episode(2)], episode(1), [episode(1), episode(2), episode(3)]);
    await clearPlayerQueue(request, [episode(2), episode(3)]);
    assert.deepEqual(requests.slice(0, 3).map(({ path, method, body }) => ({ path, method, body: JSON.parse(body) })), [
      { path: "/api/lists", method: "POST", body: { name: "Queue", kind: "episodes" } },
      { path: "/api/episodes/2/state", method: "PUT", body: { list_name: "Queue" } },
      { path: "/api/episodes/3/state", method: "PUT", body: { list_name: "Queue" } },
    ]);
    assert.deepEqual(requests.slice(3, 6).map(({ path, body }) => ({ path, body: JSON.parse(body) })), [
      { path: "/api/episodes/1/state", body: { queued: true, queue_action: "end" } },
      { path: "/api/episodes/3/state", body: { queued: true, queue_action: "end" } },
      { path: "/api/episodes/2/state", body: { queued: true, queue_action: "end" } },
    ]);
    assert.deepEqual(requests.slice(6).map(({ path, body }) => ({ path, body: JSON.parse(body) })), [
      { path: "/api/episodes/2/state", body: { queued: false } },
      { path: "/api/episodes/3/state", body: { queued: false } },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("save queue only recovers failed creation for a compatible existing list", async () => {
  for (const kind of ["episodes", "clips", null]) {
    const writes: string[] = [];
    const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
      if (path === "/api/lists" && init?.method === "POST") throw new Error("create rejected");
      if (path === "/api/lists") return [{ name: "Queue", kind }] as T;
      writes.push(path); return {} as T;
    };
    if (kind === "clips") {
      await assert.rejects(saveQueueAsList(request, "Queue", [episode(2)]), /create rejected/);
      assert.deepEqual(writes, []);
    } else {
      await saveQueueAsList(request, "Queue", [episode(2)]);
      assert.deepEqual(writes, ["/api/episodes/2/state"]);
    }
  }
});

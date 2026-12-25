import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node strip-types needs the source extension.
import { pollDelay, refreshFollowedFeeds } from "../app/dashboard/episodes/followed-feed-refresh.ts";

type Job = { job_id: string; status: string; error_message?: string | null };

function scripted(statuses: Job[]) {
  const calls: Array<{ path: string; method?: string }> = [];
  const request = async (path: string, init: RequestInit): Promise<Job> => {
    calls.push({ path, method: init.method });
    if (init.method === "POST") return { job_id: "feeds", status: "PENDING" };
    return statuses.shift() ?? { job_id: "feeds", status: "RUNNING" };
  };
  return { calls, request };
}

const noDelay = async () => undefined;

test("starts the followed-feed job and waits until it succeeds", async () => {
  const { calls, request } = scripted([
    { job_id: "feeds", status: "PENDING" },
    { job_id: "feeds", status: "RUNNING" },
    { job_id: "feeds", status: "SUCCEEDED" },
  ]);
  await refreshFollowedFeeds({ request, delay: noDelay, signal: new AbortController().signal, failure: "x" });
  assert.deepEqual(calls[0], { path: "/api/podcasts/refresh", method: "POST" });
  assert.deepEqual(calls.slice(1).map((call) => call.path), Array(3).fill("/api/jobs/feeds"));
});

test("a failed job surfaces its reason, or the fallback message", async () => {
  const withReason = scripted([{ job_id: "feeds", status: "FAILED", error_message: "exit code 1" }]);
  await assert.rejects(
    refreshFollowedFeeds({ request: withReason.request, delay: noDelay, signal: new AbortController().signal, failure: "fallback" }),
    /exit code 1/,
  );
  const stale = scripted([{ job_id: "feeds", status: "STALE" }]);
  await assert.rejects(
    refreshFollowedFeeds({ request: stale.request, delay: noDelay, signal: new AbortController().signal, failure: "fallback" }),
    /fallback/,
  );
});

test("leaving the page stops polling", async () => {
  const controller = new AbortController();
  const { calls, request } = scripted([]);
  const pending = refreshFollowedFeeds({ request, delay: pollDelay(50), signal: controller.signal, failure: "x" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  const polled = calls.length;
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(calls.length, polled, "no request after abort");
});

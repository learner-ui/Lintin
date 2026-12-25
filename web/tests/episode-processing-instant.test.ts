import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node strip-types requires explicit extensions.
import { adaptiveProcessingPollDelayMs, processingPollDelayMs } from "../app/dashboard/episodes/[id]/episode-processing-poll.ts";
// @ts-expect-error Node strip-types requires explicit extensions.
import { createdProcessingJob, createWebProviderConfigCache, isStaleProviderConflict } from "../app/dashboard/episodes/[id]/episode-provider-config-cache.ts";
// @ts-expect-error Node strip-types requires explicit extensions.
import { presentCatalogRefreshError } from "../app/dashboard/podcasts/[id]/podcast-refresh-errors.ts";

const zh = (cn: string) => cn;

test("createdProcessingJob adopts immediate RUNNING status and stage from POST response", () => {
  const running = createdProcessingJob(
    12314,
    {
      job_id: "asr_417b072b06668af4cd136f28118be7b2eb318eb909af45b0f7f307bb86b1",
      status: "RUNNING",
      stage: "preparing_audio",
      activity: "preparing_audio",
    },
    "ASR_EPISODE_TRANSCRIPTION",
  );
  assert.equal(running.status, "RUNNING");
  assert.equal(running.stage, "preparing_audio");
  assert.equal(running.activity, "preparing_audio");

  const queued = createdProcessingJob(
    12312,
    { job_id: "asr_64dfc80688970f424f7a8f38f92446ef6104824027541ff4f15e0b7ef8e8", status: "PENDING" },
    "ASR_EPISODE_TRANSCRIPTION",
  );
  assert.equal(queued.status, "PENDING");
  assert.equal(queued.stage, "queued");
});

test("adaptiveProcessingPollDelayMs probes fast while PENDING and uses normal cadence once RUNNING", () => {
  assert.equal(adaptiveProcessingPollDelayMs(100, 1, "PENDING"), 250);
  assert.equal(adaptiveProcessingPollDelayMs(350, 2, "PENDING"), 500);
  assert.equal(adaptiveProcessingPollDelayMs(900, 3, "PENDING"), 1500);
  assert.equal(adaptiveProcessingPollDelayMs(400, 1, "RUNNING"), 1500);
  assert.equal(processingPollDelayMs(45_000), 3000);
});

test("createWebProviderConfigCache deduplicates in-flight reads and invalidates on stale conflict", async () => {
  let asrCalls = 0;
  let aiCalls = 0;
  const cache = createWebProviderConfigCache({
    now: () => 1_000,
    ttlMs: 60_000,
    fetchASR: async () => {
      asrCalls += 1;
      return [];
    },
    fetchAI: async () => {
      aiCalls += 1;
      return [];
    },
  });

  await Promise.all([cache.readASR(), cache.readASR(), cache.readAI(), cache.readAI()]);
  assert.equal(asrCalls, 1);
  assert.equal(aiCalls, 1);

  assert.equal(isStaleProviderConflict(new Error("AI provider must match the current Developer profile")), true);
  assert.equal(isStaleProviderConflict(new Error("积分不足")), false);

  cache.invalidate();
  await cache.readASR();
  assert.equal(asrCalls, 2);
});

test("presentCatalogRefreshError strips internal prefixes and translates XML parser failures", () => {
  const msg = presentCatalogRefreshError(
    "post-processing failed: RSS parser failed: <unknown>:2:0: syntax error",
    zh,
  );
  assert.equal(msg.includes("<unknown>"), false);
  assert.equal(msg.includes("post-processing failed"), false);
  assert.equal(msg.includes("已有内容不受影响"), true);

  const preserved = presentCatalogRefreshError("来源暂未返回可用节目，已有内容已保留，请稍后重试", zh);
  assert.equal(preserved, "来源暂未返回可用节目，已有内容已保留，请稍后重试");
});

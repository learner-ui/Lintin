import type { AIProvider, ASRProfile, ProcessingJob } from "./episode-types";

export type CreatedProcessingPayload = {
  job_id: string;
  kind?: string;
  status?: ProcessingJob["status"];
  stage?: ProcessingJob["stage"];
  activity?: ProcessingJob["activity"];
  progress?: number;
};

const PROVIDER_CACHE_TTL_MS = 60_000;

export function effectiveASRProfile(profiles: ASRProfile[]): ASRProfile | null {
  return (
    profiles.find(
      (profile) =>
        profile.active_for_tasks.includes("episode_processing")
        && profile.enabled
        && profile.adapter_status === "available"
        && Boolean(profile.selected_model)
        && (profile.provider_type === "local" || profile.ready_credential_count > 0),
    ) || null
  );
}

export function effectiveAIProvider(providers: AIProvider[]): AIProvider | null {
  return (
    providers.find(
      (provider) =>
        provider.is_active
        && provider.enabled
        && provider.has_api_key
        && Boolean(provider.model),
    ) || null
  );
}

export function createdProcessingJob(
  episodeId: number,
  created: CreatedProcessingPayload,
  defaultKind: string,
): ProcessingJob {
  const running = created.status === "RUNNING";
  const stage: ProcessingJob["stage"] = running
    ? created.stage || (defaultKind === "EPISODE_AI_PIPELINE" ? "cleaning_transcript" : "preparing_audio")
    : "queued";
  const activity: ProcessingJob["activity"] = running
    ? created.activity || stage
    : "queued";
  return {
    job_id: created.job_id,
    episode_id: episodeId,
    kind: created.kind || defaultKind,
    status: running ? "RUNNING" : "PENDING",
    stage,
    activity,
    progress: running && typeof created.progress === "number" ? created.progress : 0,
    progress_is_estimate: true,
    error_message: null,
  };
}

export function isStaleProviderConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return (
    message.includes("must match the current developer profile")
    || message.includes("not assigned to episode processing")
    || message.includes("asr provider profile is disabled")
    || message.includes("asr provider adapter is unavailable")
    || message.includes("provider is disabled")
  );
}

export function createWebProviderConfigCache(deps: {
  fetchASR: () => Promise<ASRProfile[]>;
  fetchAI: () => Promise<AIProvider[]>;
  now?: () => number;
  ttlMs?: number;
}) {
  const { fetchASR, fetchAI, now = Date.now, ttlMs = PROVIDER_CACHE_TTL_MS } = deps;

  let asrEntry: { value: ASRProfile[]; expiresAt: number } | null = null;
  let aiEntry: { value: AIProvider[]; expiresAt: number } | null = null;
  let asrInFlight: Promise<ASRProfile[]> | null = null;
  let aiInFlight: Promise<AIProvider[]> | null = null;

  function readASR(force = false): Promise<ASRProfile[]> {
    if (!force && asrEntry && asrEntry.expiresAt > now()) {
      return Promise.resolve(asrEntry.value);
    }
    if (!force && asrInFlight) return asrInFlight;
    const req = fetchASR()
      .then((rows) => {
        asrEntry = { value: rows, expiresAt: now() + ttlMs };
        return rows;
      })
      .finally(() => {
        if (asrInFlight === req) asrInFlight = null;
      });
    asrInFlight = req;
    return req;
  }

  function readAI(force = false): Promise<AIProvider[]> {
    if (!force && aiEntry && aiEntry.expiresAt > now()) {
      return Promise.resolve(aiEntry.value);
    }
    if (!force && aiInFlight) return aiInFlight;
    const req = fetchAI()
      .then((rows) => {
        aiEntry = { value: rows, expiresAt: now() + ttlMs };
        return rows;
      })
      .finally(() => {
        if (aiInFlight === req) aiInFlight = null;
      });
    aiInFlight = req;
    return req;
  }

  function warm(): void {
    void readASR(false).catch(() => {});
    void readAI(false).catch(() => {});
  }

  function invalidate(): void {
    asrEntry = null;
    aiEntry = null;
  }

  return { readASR, readAI, warm, invalidate };
}

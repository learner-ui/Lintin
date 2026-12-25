export type ClipSummary = { title: string; points: string[] };
/** What the summary section needs from a platform: Web HTTP hook or iOS native client. */
export type ClipSummaryPort = {
  state: ClipSummaryState | null; error: string; operationError: string;
  provider: { provider_name: string; model: string } | null; preparing: boolean;
  prepare: () => Promise<void>; confirm: () => void; cancel: () => void; retryRead: () => void;
};
export type ClipSummaryState = {
  status: "NOT_STARTED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "STALE";
  summary: ClipSummary | null; error?: string | null; run_id?: string | null;
};

export function validateClipSummaryState(value: unknown): ClipSummaryState {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid clip summary response");
  const state = value as ClipSummaryState;
  if (!["NOT_STARTED", "RUNNING", "SUCCEEDED", "FAILED", "STALE"].includes(state.status)) throw new Error("Invalid clip summary status");
  if (state.summary !== null && (!state.summary || typeof state.summary.title !== "string" || !state.summary.title.trim() || !Array.isArray(state.summary.points) || !state.summary.points.length || state.summary.points.some(point => typeof point !== "string" || !point.trim()))) throw new Error("Invalid clip summary content");
  if (state.status === "SUCCEEDED" && !state.summary) throw new Error("Missing completed clip summary");
  if (state.status !== "SUCCEEDED" && state.summary !== null) throw new Error("Unexpected incomplete clip summary");
  return state;
}

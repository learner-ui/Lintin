import { api } from "../../lib/api";
import type { components } from "../../lib/generated/openapi";

export type PoolSnapshot = components["schemas"]["PoolSnapshot"];
export type PoolAccount = components["schemas"]["PoolAccount"];
export type PoolJob = components["schemas"]["PoolJob"];

function validateSnapshot(value: unknown): PoolSnapshot {
  const result = value as PoolSnapshot | null;
  if (!result || typeof result.configured !== "boolean" || typeof result.checked_at !== "string"
    || !Array.isArray(result.accounts) || !Array.isArray(result.jobs)
    || (result.configured && (!result.health || result.health.status !== "ok"))) {
    throw new Error("ASR 服务看板数据格式异常，请稍后刷新。");
  }
  return result;
}

export function loadPoolSnapshot(signal: AbortSignal) {
  return api<PoolSnapshot>("/api/admin/asr-pool", { signal }, validateSnapshot);
}

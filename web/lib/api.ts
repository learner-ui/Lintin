import type { ApiResponseValidator } from "./api-response-validators";
import { assertBetaRequestAllowed, betaReadOnly } from "../features/beta/beta-mode";
import { hostedMode, isLoginRequired, SESSION_EXPIRED_EVENT } from "../features/accounts/hosted-mode";

export class ApiError extends Error {
  readonly status: number;
  readonly loginRequired: boolean;

  constructor(message: string, status: number, loginRequired: boolean) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.loginRequired = loginRequired;
  }
}

export async function api<T>(
  path: string,
  init?: RequestInit,
  validate?: ApiResponseValidator<T>,
): Promise<T> {
  assertBetaRequestAllowed(betaReadOnly, init?.method);
  const response = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });
  if (!response.ok) {
    const raw = await response.text();
    let detail = raw;
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
      if (payload && typeof payload === "object" && "detail" in payload && typeof payload.detail === "string") detail = payload.detail;
    } catch {
      // Keep a non-JSON upstream message as the fallback error text.
    }
    const loginRequired = isLoginRequired(response.status, payload);
    if (hostedMode && loginRequired && !path.startsWith("/api/public/") && typeof window !== "undefined" && !init?.signal?.aborted) {
      // Identity belongs to the session provider. Transport never navigates or
      // interprets a quota/permission/provider error as a signed-out session.
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    }
    throw new ApiError(detail || `请求失败：${response.status}`, response.status, loginRequired);
  }
  if (response.status === 204) return undefined as T;
  const payload: unknown = await response.json();
  return validate ? validate(payload, path) : payload as T;
}

export function audioUrl(episodeId: number): string {
  return `/api/episodes/${episodeId}/audio`;
}

export function exportUrl(episodeId: number, kind: string): string {
  return `/api/episodes/${episodeId}/export/${kind}`;
}

export function clipUrl(clipId: string): string {
  return `/api/clips/${clipId}/audio`;
}

export { plainText } from "../../packages/podcast-domain/src/plain-text";

export { durationLabel } from "./episode-presentation";

export { timeLabel } from "../../packages/podcast-domain/src/time-label";

export { dateLabel } from "../../packages/podcast-domain/src/date-label";

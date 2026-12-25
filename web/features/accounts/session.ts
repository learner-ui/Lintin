import { loginUrl } from "./hosted-mode";

export type SessionUser = { id: number; email: string; role: "admin" | "member"; status: string; display_name?: string | null; created_at?: string };
export type SessionState =
  | { status: "loading" }
  | { status: "signed-in"; user: SessionUser }
  | { status: "signed-out" };

async function detail(response: Response): Promise<string> {
  try {
    const payload = await response.json() as { detail?: unknown };
    if (typeof payload.detail === "string") return payload.detail;
  } catch {
    // Fall back to the status line for non-JSON proxy errors.
  }
  return `请求失败：${response.status}`;
}

// Raw fetch: an invalid code and an expired session have different 401 meanings.
export async function fetchSession(signal?: AbortSignal): Promise<SessionState> {
  const response = await fetch("/api/auth/me", { cache: "no-store", signal });
  if (response.status === 401) return { status: "signed-out" };
  if (!response.ok) throw new Error(await detail(response));
  const payload = await response.json() as { user: SessionUser | null };
  return payload.user ? { status: "signed-in", user: payload.user } : { status: "signed-out" };
}

async function post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error(await detail(response));
  return response;
}

export async function requestLoginCode(email: string): Promise<void> {
  await post("/api/auth/request-code", { email });
}

export async function verifyLoginCode(email: string, code: string, signal?: AbortSignal): Promise<SessionUser> {
  const payload = await (await post("/api/auth/verify", { email, code }, signal)).json() as { user: SessionUser };
  return payload.user;
}

export async function signOut(currentPath: string, signal?: AbortSignal): Promise<void> {
  const flushes: Promise<void>[] = [];
  window.dispatchEvent(new CustomEvent("lintin:flush-playback", { detail: flushes }));
  // Preserve failed checkpoints in their own account journal; logout remains usable offline.
  await Promise.allSettled(flushes);
  await post("/api/auth/logout", {}, signal);
  if (!signal?.aborted) window.location.assign(currentPath.startsWith("/dashboard") ? "/dashboard/home" : loginUrl("/dashboard/home"));
}

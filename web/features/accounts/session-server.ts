import "server-only";
import { cookies } from "next/headers";
import { hostedMode } from "./hosted-mode";
import type { SessionState } from "./session";

const origin = process.env.PNLAB_API_ORIGIN || "http://127.0.0.1:8877";

export async function initialHostedSession(): Promise<SessionState> {
  if (!hostedMode) return { status: "loading" };
  const cookie = (await cookies()).get("lintin_session");
  if (!cookie) return { status: "signed-out" };
  // A Cookie is not proof of identity. Render the public shell immediately;
  // the client validates the session before any personal request is enabled.
  return { status: "loading" };
}

/** SSR only, public DTO only; never forward the visitor's Cookie to public reads. */
export async function publicPageData<T>(path: string): Promise<T | undefined> {
  if (!hostedMode || !path.startsWith("/api/public/")) return undefined;
  try {
    const response = await fetch(`${origin}${path}`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    return response.ok ? await response.json() as T : undefined;
  } catch { return undefined; }
}

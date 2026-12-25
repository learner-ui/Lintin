/** Build-time deployment mode (ADR 0001). Local Web and iOS builds never require login. */
export const hostedMode = process.env.NEXT_PUBLIC_PNLAB_HOSTED === "1";

/** Hosted members use the providers the admin configured; only admins see Developer settings (ADR 0001 §4). */
export function providerSettingsVisible(hosted: boolean, role: "admin" | "member" | undefined): boolean {
  return !hosted || role === "admin";
}

export const LOGIN_PATH = "/login";
export const SESSION_EXPIRED_EVENT = "pnlab:session-expired";
const DEFAULT_AFTER_LOGIN = "/dashboard/home";

/** Only same-origin app paths may be used as a post-login destination. */
export function safeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return DEFAULT_AFTER_LOGIN;
  if (value === LOGIN_PATH || value.startsWith(`${LOGIN_PATH}?`) || value.startsWith(`${LOGIN_PATH}/`)) return DEFAULT_AFTER_LOGIN;
  return value;
}

export function loginUrl(currentPath: string): string {
  return `${LOGIN_PATH}?next=${encodeURIComponent(safeNextPath(currentPath))}`;
}

export function isLoginRequired(status: number, payload: unknown): boolean {
  return status === 401 && typeof payload === "object" && payload !== null && (payload as { login_required?: unknown }).login_required === true;
}

import { api } from "../../lib/api";
import type { SessionUser } from "./session";

export type AccountProfile = SessionUser & { display_name: string | null; has_password: boolean; can_delete: boolean };

const post = <T>(path: string, body: unknown, signal?: AbortSignal) => api<T>(path, { method: "POST", body: JSON.stringify(body), signal });

export const passwordAuth = {
  login: (email: string, password: string, signal?: AbortSignal) => post<{ user: SessionUser }>("/api/auth/password/login", { email, password }, signal),
  signup: (email: string, password: string, signal?: AbortSignal) => post("/api/auth/password/signup", { email, password }, signal),
  requestReset: (email: string, signal?: AbortSignal) => post("/api/auth/password/request-reset", { email }, signal),
  reset: (email: string, code: string, password: string, signal?: AbortSignal) => post("/api/auth/password/reset", { email, code, password }, signal),
};

export const accountProfile = {
  read: (signal?: AbortSignal) => api<AccountProfile>("/api/account", { signal }),
  saveName: (display_name: string, signal?: AbortSignal) => api<AccountProfile>("/api/account", { method: "PATCH", body: JSON.stringify({ display_name }), signal }),
  requestDeleteCode: (signal?: AbortSignal) => post("/api/account/delete-code", {}, signal),
  remove: (code: string, signal?: AbortSignal) => api<{ status: "deleted"; cleanup_pending: boolean }>("/api/account", { method: "DELETE", body: JSON.stringify({ code }), signal }),
};

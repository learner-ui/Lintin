/** Client presentation/request policy only. FastAPI remains the authority for every action. */
export type SessionMode = "local" | "loading" | "guest" | "member";

export function sessionCapabilities(mode: SessionMode) {
  const personal = mode === "local" || mode === "member";
  return { personal, publicOnly: !personal, identityPending: mode === "loading" };
}

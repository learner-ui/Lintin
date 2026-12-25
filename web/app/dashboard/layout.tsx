import { WebShell as Shell } from "../../components/WebShell";
import { PlayerProvider } from "../../components/PlayerProvider";
import { HostedSessionProvider } from "../../features/accounts/session-context";

import { MemberActionProvider } from "../../features/accounts/member-action";
import { initialHostedSession } from "../../features/accounts/session-server";
import { Suspense } from "react";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const initial = await initialHostedSession();
  // The session state sits above the player and the shell so a guest never fires
  // a personal request and a member keeps theirs (ADR 0001 游客预览).
  return <HostedSessionProvider initial={initial}><MemberActionProvider><PlayerProvider><Shell>
    <Suspense fallback={<div className="loading-grid" role="status">正在读取内容…</div>}>{children}</Suspense>
  </Shell></PlayerProvider></MemberActionProvider></HostedSessionProvider>;
}

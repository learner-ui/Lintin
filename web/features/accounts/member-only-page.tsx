"use client";

import type { ReactNode } from "react";
import { useHostedSession } from "./session-context";
import { MemberGate } from "./member-gate";

/** Branch owner for personal pages: guests see the shared sign-in gate, members
 * the page itself. The page body stays a child component so its hooks are not
 * conditionally executed (ADR 0001 游客预览). */
export function MemberOnlyPage({ children, title, description }: {
  children: ReactNode;
  title?: string;
  description?: string;
}) {
  const session = useHostedSession();
  if (session.mode === "guest") return <MemberGate title={title} description={description} />;
  if (session.mode === "loading") return <div className="hosted-session-pending" aria-busy="true" />;
  return <>{children}</>;
}

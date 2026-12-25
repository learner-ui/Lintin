"use client";

import { MemberOnlyPage } from "../../../../features/accounts/member-only-page";
import { AskQueryWorkspace } from "../ask-query-workspace";

export function AskQueryPageClient({ question }: { question: string }) {
  return <MemberOnlyPage><AskQueryWorkspace key={question} question={question} /></MemberOnlyPage>;
}

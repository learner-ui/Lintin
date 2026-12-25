"use client";

import { MemberOnlyPage } from "../../../features/accounts/member-only-page";
import { BillingSurface } from "./billing-surface";
import { hostedMode } from "../../../features/accounts/hosted-mode";
import { useShellPlatform } from "../../../components/ShellPlatform";

function BillingPageBody() {
  const { account } = useShellPlatform();
  return <BillingSurface welcomeCredits={hostedMode ? 200 : 100} account={hostedMode ? account : undefined} />;
}

export default function BillingPage() {
  return <MemberOnlyPage><BillingPageBody /></MemberOnlyPage>;
}

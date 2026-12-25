"use client";

import { MemberOnlyPage } from "../../../features/accounts/member-only-page";
import { useShellPlatform } from "../../../components/ShellPlatform";
import { hostedMode, providerSettingsVisible } from "../../../features/accounts/hosted-mode";
import { DeveloperSettings } from "./developer-settings";
import { MemberSettings } from "./member-settings";
import { SettingsPageSurface } from "./settings-page-surface";
import { HostedAccountSettings } from "../../../features/accounts/account-settings";

function SettingsPageBody() {
  const { account } = useShellPlatform();
  const showDeveloper = providerSettingsVisible(hostedMode, account?.role);
  const admin = hostedMode && account?.role === "admin";
  return <SettingsPageSurface
    hosted={hostedMode}
    account={hostedMode ? <HostedAccountSettings /> : undefined}
    developer={showDeveloper ? <DeveloperSettings showPool={admin} /> : null}
    showDeveloper={showDeveloper}
    members={admin ? <MemberSettings /> : undefined}
  />;
}

export default function SettingsPage() {
  return <MemberOnlyPage><SettingsPageBody /></MemberOnlyPage>;
}

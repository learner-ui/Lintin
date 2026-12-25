"use client";

import { useEffect, useState } from "react";
import { ASRProviderSettings } from "./asr-provider-settings";
import { DeveloperSettingsSurface, type DeveloperTab } from "./developer-settings-surface";
import { LLMProviderSettings } from "./llm-provider-settings";
import { ASRPoolMonitor } from "./asr-pool-monitor";

function tabFromLocation(showPool: boolean): DeveloperTab {
  const value = new URLSearchParams(window.location.search).get("provider");
  return showPool && value === "pool" ? "pool" : value === "asr" ? "asr" : "llm";
}

export function DeveloperSettings({ showPool = false }: { showPool?: boolean }) {
  const [tab, setTab] = useState<DeveloperTab>("llm");

  useEffect(() => {
    const readTab = () => setTab(tabFromLocation(showPool));
    readTab();
    window.addEventListener("popstate", readTab);
    return () => window.removeEventListener("popstate", readTab);
  }, [showPool]);

  function selectTab(next: DeveloperTab) {
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set("provider", next);
    window.history.pushState({}, "", url);
  }

  return <DeveloperSettingsSurface tab={tab} selectTab={selectTab} llm={<LLMProviderSettings />} asr={<ASRProviderSettings />} pool={showPool ? <ASRPoolMonitor /> : undefined} />;
}

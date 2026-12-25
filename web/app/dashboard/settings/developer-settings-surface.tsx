"use client";

import type { ReactNode } from "react";
import { useLanguage } from "../../../components/LanguageProvider";
import "./developer-settings.css";
import poolStyles from "./asr-pool-monitor.module.css";

export type DeveloperTab = "llm" | "asr" | "pool";

/** Developer section tabs shared by Web and iOS; each platform supplies its provider panels and tab routing. */
export function DeveloperSettingsSurface({ tab, selectTab, llm, asr, pool }: {
  tab: DeveloperTab; selectTab: (next: DeveloperTab) => void; llm: ReactNode; asr: ReactNode; pool?: ReactNode;
}) {
  const { text } = useLanguage();
  return (
    <div className="developer-settings">
      <div className={`developer-provider-tabs${pool ? ` ${poolStyles.withPool}` : ""}`} role="tablist" aria-label={text("开发者服务类型", "Developer provider type")}>
        <button id="developer-tab-llm" type="button" role="tab" aria-label={text("大语言模型 API", "LLM Providers")} aria-selected={tab === "llm"} aria-controls="developer-panel-llm" className={tab === "llm" ? "active" : ""} onClick={() => selectTab("llm")}>{pool ? text("语言模型", "LLM APIs") : text("大语言模型 API", "LLM Providers")}</button>
        <button id="developer-tab-asr" type="button" role="tab" aria-label={text("ASR 转录 API", "ASR Providers")} aria-selected={tab === "asr"} aria-controls="developer-panel-asr" className={tab === "asr" ? "active" : ""} onClick={() => selectTab("asr")}>{pool ? text("语音转录", "ASR APIs") : text("ASR 转录 API", "ASR Providers")}</button>
        {pool ? <button id="developer-tab-pool" type="button" role="tab" aria-label={text("ASR 服务看板", "ASR Monitor")} aria-selected={tab === "pool"} aria-controls="developer-panel-pool" className={tab === "pool" ? "active" : ""} onClick={() => selectTab("pool")}>{text("ASR 看板", "ASR Monitor")}</button> : null}
      </div>
      {tab === "llm" ? <div id="developer-panel-llm" role="tabpanel" aria-labelledby="developer-tab-llm">{llm}</div> : null}
      {tab === "asr" ? <div id="developer-panel-asr" role="tabpanel" aria-labelledby="developer-tab-asr">{asr}</div> : null}
      {tab === "pool" && pool ? <div id="developer-panel-pool" role="tabpanel" aria-labelledby="developer-tab-pool">{pool}</div> : null}
    </div>
  );
}

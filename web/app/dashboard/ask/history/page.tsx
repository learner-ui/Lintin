"use client";

import { MemberOnlyPage } from "../../../../features/accounts/member-only-page";
import { useEffect, useState } from "react";
import { AskHistorySurface } from "../ask-history-surface";
import { useLanguage } from "../../../../components/LanguageProvider";
import { api } from "../../../../lib/api";
import type { AIRun } from "../ask-types";

function AskHistoryPageBody() {
  const { text } = useLanguage();
  const [runs, setRuns] = useState<AIRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    api<AIRun[]>("/api/ai/runs?limit=100", { signal: controller.signal }).then((items) => {
      if (!active) return;
      setRuns(items.filter((item) => item.task === "ask" && item.status === "SUCCEEDED" && item.question));
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : text("无法读取问答历史。", "Question history could not be loaded."));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; controller.abort(); };
  }, [text]);

  return <AskHistorySurface runs={runs} loading={loading} error={error} />;
}

export default function AskHistoryPage() {
  return <MemberOnlyPage><AskHistoryPageBody /></MemberOnlyPage>;
}

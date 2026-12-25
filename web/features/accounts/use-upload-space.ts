"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "../../components/LanguageProvider";
import { api } from "../../lib/api";
import { hostedMode } from "./hosted-mode";
import { formatRetention, formatSpace } from "./upload-space";

type UploadUsage = { used_bytes: number | null; limit_bytes: number | null; retention_days?: number | null };

/** Hosted uploads live in a private server space (ADR 0002); local builds keep the device note. */
export function useUploadSpaceNote(jobStatus?: string): string | undefined {
  const { text } = useLanguage();
  const [usage, setUsage] = useState<UploadUsage | null>(null);
  useEffect(() => {
    if (!hostedMode) return;
    const controller = new AbortController();
    api<UploadUsage>("/api/uploads/usage", { signal: controller.signal })
      .then(setUsage)
      .catch((error: unknown) => { if (!controller.signal.aborted) console.error("Upload usage failed", error); });
    return () => controller.abort();
  }, [jobStatus]);
  if (!hostedMode || usage?.used_bytes == null || usage.limit_bytes == null) return undefined;
  const used = formatSpace(usage.used_bytes), limit = formatSpace(usage.limit_bytes);
  const days = usage.retention_days;
  if (!days) {
    return text(
      `• 音频保存在你的私人上传空间，只有你能看到（已用 ${used}，共 ${limit}），直到你主动删除。`,
      `• Audio stays in your private upload space, visible only to you (${used} of ${limit} used) until you delete it.`,
    );
  }
  return text(
    `• 音频在你的私人上传空间保存 ${formatRetention(days, "zh")}，只有你能看到（已用 ${used}，共 ${limit}）；到期后音频自动删除，逐字稿和 AI 结果保留。`,
    `• Audio stays in your private upload space for ${formatRetention(days, "en")}, visible only to you (${used} of ${limit} used); after that the audio is deleted and transcripts and AI results stay.`,
  );
}

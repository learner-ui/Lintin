"use client";

import { useEffect, useRef } from "react";
import { ShellLink as Link } from "../../../../components/ShellPlatform";
import { useLanguage } from "../../../../components/LanguageProvider";
import { LibraryConfirmationDialog } from "../../../../components/LibraryConfirmationDialog";
import { Loader } from "lucide-react";
import type { ClipSummary, ClipSummaryPort } from "./clip-summary-contract";
import type { ClipDetailData } from "./clip-detail-types";
import layout from "./clip-detail.module.css";
import styles from "./clip-summary.module.css";

export function ClipSummarySection({ clip, onSummary, data }: { clip: ClipDetailData; onSummary: (summary: ClipSummary | null) => void; data: ClipSummaryPort }) {
  const { text } = useLanguage();
  const generateButton = useRef<HTMLButtonElement>(null);
  const summary = data.state ? data.state.summary : clip.summary;
  const running = data.state?.status === "RUNNING" || (!data.state && clip.summary_status === "RUNNING");
  const failed = data.state?.status === "FAILED";
  const stale = data.state?.status === "STALE";
  const hasTranscript = clip.sentences.some(sentence => sentence.text.trim());
  const noProvider = data.error === "NO_ACTIVE_PROVIDER";
  useEffect(() => { if (data.state) onSummary(data.state.summary); }, [data.state, onSummary]);
  return <section className={layout.section} aria-label={text("片段摘要", "Clip summary")}>
    {!running ? <h2>{text("摘要", "Summary")}</h2> : null}
    <div className={running ? undefined : layout.summary}>
      {running ? <div className={styles.processing} role="status" aria-busy="true"><Loader className={styles.spinner} size={20} /><p>{text("此片段正在处理中，请稍候…", "This clip is currently being processed. Please wait…")}</p></div> : <>
        <h3>{summary?.title || clip.title}</h3>
        {summary ? <ol>{summary.points.map((point, index) => <li key={index}><span aria-hidden="true">{index + 1}.</span><span>{point}</span></li>)}</ol> : <>
          <p className={layout.empty}>{failed ? text("摘要未完成，请确认后重试。", "Summary did not complete. Confirm to retry.") : stale ? text("片段内容已更新，请重新生成摘要。", "The clip changed. Generate a new summary.") : !hasTranscript ? text("该时间范围暂无逐字稿", "No transcript in this time range") : text("尚未生成片段摘要", "No clip summary yet")}</p>
          <button ref={generateButton} className={styles.action} disabled={!data.state || data.preparing || !hasTranscript || Boolean(data.error && !noProvider)} onClick={() => void data.prepare()}>{data.preparing ? text("正在读取模型…", "Loading model…") : failed || stale ? text("重新生成", "Try again") : text("生成摘要", "Generate summary")}</button>
        </>}
      </>}
      {data.error ? <p className={styles.error} role="alert">{noProvider ? text("请先启用一个模型服务。", "Enable a model service first.") : text("无法读取摘要状态，请重试检查。", "Cannot read summary status. Check again.")} {noProvider ? <Link href="/dashboard/settings?section=developer&provider=llm">{text("打开设置", "Open settings")}</Link> : <button className={styles.action} onClick={data.retryRead}>{text("检查状态", "Check status")}</button>}</p> : null}
      {data.operationError && !running && !summary && !failed ? <p className={styles.error} role="alert">{text("生成请求未完成，请检查模型设置后重试。", "The request did not complete. Check model settings and retry.")}</p> : null}
    </div>
    {data.provider ? <LibraryConfirmationDialog title={text("生成片段摘要", "Generate clip summary")}
      description={text(`将此片段的文字发送至 ${data.provider.provider_name}（${data.provider.model}）生成摘要，可能产生服务商费用。`, `Send this clip's text to ${data.provider.provider_name} (${data.provider.model}) to generate a summary. Provider charges may apply.`)}
      confirmLabel={text("生成", "Generate")} pendingLabel={text("正在开始…", "Starting…")} onClose={data.cancel} returnFocusRef={generateButton}
      onConfirm={async () => { data.confirm(); }} /> : null}
  </section>;
}

"use client";

import Link from "../../../../features/accounts/episode-link";
import type { AIProvider, EpisodeDetail } from "./episode-types";

type WorkspaceText = (chinese: string, english: string) => string;

type EpisodeWorkspaceToolsDialogProps = {
  open: boolean;
  reviewGate: EpisodeDetail["quality"]["review_gate"];
  activeProvider: AIProvider | null;
  aiBusy: "knowledge" | "review" | null;
  aiProviderId: number | null;
  text: WorkspaceText;
  onClose: () => void;
  onRequestProcess: (trigger: HTMLButtonElement, mode: "draft" | "faithful") => void;
  onGenerateAI: (task: "knowledge" | "review") => void;
};

export function EpisodeWorkspaceToolsDialog({
  open,
  reviewGate,
  activeProvider,
  aiBusy,
  aiProviderId,
  text,
  onClose,
  onRequestProcess,
  onGenerateAI,
}: EpisodeWorkspaceToolsDialogProps) {
  if (!open) return null;
  return <div className="modal-backdrop" role="presentation">
    <section className="modal-card tools-modal" role="dialog" aria-modal="true" aria-label={text("处理与智能工具", "Processing and AI tools")}>
      <div className="modal-heading"><div><span className="eyebrow">{text("高级工具", "Advanced tools")}</span><h2>{text("处理与智能工具", "Processing & AI tools")}</h2></div><button onClick={onClose}>×</button></div>
      <div className="tool-modal-section">
        <div><strong>{text("本地音频流程", "Local audio workflow")}</strong><p>{text("忠实成稿会执行本地多 ASR、标题与漏句检查；快速草稿不会获得 PASS。", "Faithful processing runs local multi-ASR, heading, and omission checks. Fast drafts never receive PASS.")}</p></div>
        <div className="tool-modal-actions">
          <button disabled={reviewGate === "PASS"} onClick={(event) => { onClose(); onRequestProcess(event.currentTarget, "draft"); }}>{text("快速草稿", "Fast draft")}</button>
          <button className="primary-button" onClick={(event) => { onClose(); onRequestProcess(event.currentTarget, "faithful"); }}>{reviewGate === "PASS" ? text("重新忠实审校", "Review faithfully again") : text("生成忠实成稿", "Create faithful transcript")}</button>
        </div>
      </div>
      <div className="tool-modal-section">
        <div><strong>{text("外部模型（只读、可选）", "External model (read-only, optional)")}</strong><p>{text("Ask AI 只发送检索命中的短引文；智能摘要会发送本集完整忠实审校稿；风险审校最多发送 4 个高风险片段。所有生成物单独保存，不会覆盖忠实稿。", "Ask AI sends only retrieved quotations. AI summaries send the complete faithful transcript. Risk review sends at most four high-risk snippets. Generated content is archived separately and never overwrites the faithful transcript.")}</p></div>
        <div className="episode-ai-provider"><span>{text("Developer 当前使用", "Developer current")}</span><strong>{activeProvider ? `${activeProvider.provider_name} · ${activeProvider.model}` : "—"}</strong></div>
        <div className="tool-modal-actions">
          <Link href="/dashboard/ask" onClick={onClose}>✦ {text("打开 Ask AI", "Open Ask AI")}</Link>
          <button disabled={aiBusy !== null || !aiProviderId} onClick={() => onGenerateAI("review")}>{aiBusy === "review" ? text("片段审校中…", "Reviewing snippets…") : text("实验性片段审校", "Experimental snippet review")}</button>
          <button disabled={aiBusy !== null || !aiProviderId} onClick={() => onGenerateAI("knowledge")}>{aiBusy === "knowledge" ? text("智能摘要生成中…", "Generating AI summary…") : text("生成智能摘要", "Generate AI summary")}</button>
        </div>
        <small className="provider-boundary">{text("第三方服务可能超时或计费；失败只记录日志，不会阻塞本地工作流。", "Third-party services may time out or charge usage. Failures are logged and never block the local workflow.")}</small>
      </div>
      <Link className="settings-link" href="/dashboard/settings" onClick={onClose}>⚙ {text("管理模型档案", "Manage provider profiles")}</Link>
    </section>
  </div>;
}

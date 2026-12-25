// Frozen Web confirmation baseline for isolated regression only.
// Original episode-unprocessed-state.tsx SHA-256: 6c5e349001d606c11f97ebc59772cbbb02b820c77caf063c85a8a3101e8ebb49
// Only next/link and unused DTO types are replaced in this fixture; production never imports it.
import { useEffect, useRef } from "react";
import type { AnchorHTMLAttributes } from "react";
type ASRProfile = { provider_type: string; display_name: string };
type AIProvider = { provider_name: string };
const Link = (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />;
type ConfirmProps = {
  open: boolean;
  episodeTitle: string;
  asrProfile: ASRProfile | null;
  aiProvider: AIProvider | null;
  loading: boolean;
  busy: boolean;
  error: string;
  includeAI: boolean;
  text: (zh: string, en: string) => string;
  onConfirm: () => void;
  onCancel: () => void;
};

export function EpisodeProcessConfirmDialog({ open, asrProfile, aiProvider, loading, busy, error, includeAI, text, onConfirm, onCancel }: ConfirmProps) {
  const dialogRef = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const isLocal = asrProfile?.provider_type === "local";
  const ready = Boolean(asrProfile && (!includeAI || aiProvider));

  useEffect(() => {
    if (!open) return;
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = priorOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onCancel, open]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => cancelRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  if (!open) return null;
  return <div className="episode-process-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
    <section ref={dialogRef} className="episode-process-dialog" role="alertdialog" aria-modal="true" aria-labelledby="episode-process-title" aria-describedby={asrProfile ? "episode-process-description" : undefined} aria-busy={busy}>
      <div className="episode-process-heading">
        <h2 id="episode-process-title">{text("AI 处理", "AI Processing")}</h2>
      </div>
      {asrProfile ? <p id="episode-process-description" className="episode-process-description">{text(
        `${isLocal ? "音频将在本机转录" : `音频将发送至 ${asrProfile.display_name} 进行转录`}${includeAI ? `，逐字稿将由 ${aiProvider?.provider_name || "当前 AI 服务"} 生成摘要等内容` : ""}。${!isLocal || includeAI ? "处理可能产生第三方费用。" : ""}`,
        `${isLocal ? "Audio is transcribed on this device" : `Audio is sent to ${asrProfile.display_name} for transcription`}${includeAI ? `, then the transcript is sent to ${aiProvider?.provider_name || "your AI service"} to generate summaries and other content` : ""}.${!isLocal || includeAI ? " Third-party charges may apply." : ""}`,
      )}</p> : null}
      {loading ? <p className="episode-process-status">{text("正在读取 Developer 处理配置…", "Loading the Developer processing configuration…")}</p> : null}
      {!loading && !asrProfile ? <p className="episode-process-status is-error">{text("没有可用的单集处理 ASR。", "No usable ASR is assigned to episode processing.")} <Link href="/dashboard/settings?section=developer&provider=asr">{text("前往 Developer 设置", "Open Developer settings")}</Link></p> : null}
      {!loading && includeAI && !aiProvider ? <p className="episode-process-status is-error">{text("当前 LLM 档案未启用、缺少 Key 或模型。", "The current LLM profile is disabled or missing its key or model.")} <Link href="/dashboard/settings?section=developer&provider=llm">{text("前往 Developer 设置", "Open Developer settings")}</Link></p> : null}
      {error ? <p className="episode-process-status is-error" role="alert">{error}</p> : null}
      <div className="episode-process-actions">
        <button type="button" className="episode-process-continue" disabled={!ready || loading || busy} onClick={onConfirm}>{busy ? text("正在创建任务…", "Creating task…") : text("继续", "Continue")}</button>
        <button ref={cancelRef} type="button" className="episode-process-cancel" disabled={busy} onClick={onCancel}>{text("取消", "Cancel")}</button>
      </div>
    </section>
  </div>;
}

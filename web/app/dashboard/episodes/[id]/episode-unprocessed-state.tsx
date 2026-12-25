"use client";

import { useEffect, useState } from "react";
import { ShellLink as Link } from "../../../../components/ShellPlatform";
import { EpisodeProcessConfirmSurface } from "./episode-process-confirm-surface";
import { EpisodeProcessingSurface, type EpisodeProgressPresentation } from "./episode-processing-surface";
import { useLanguage } from "../../../../components/LanguageProvider";
import type { AIProvider, ASRProfile, ProcessingJob } from "./episode-types";
import { EpisodeShownotes } from "./episode-shownotes";
import { presentProcessingError } from "./episode-processing-errors";

type Props = {
  title: string;
  description?: string | null;
  descriptionHtml?: string | null;
  plainText?: boolean;
  duration?: number;
  seek?: (seconds: number) => void;
  transcriptReady: boolean;
  processingJob: ProcessingJob | null;
  starting?: boolean;
  completing?: boolean;
  text: (zh: string, en: string) => string;
  onRequestProcess: (trigger: HTMLButtonElement) => void;
  onRetry: (trigger: HTMLButtonElement) => void;
  /** Someone else processed this episode; the user unlocks it instead of processing again. */
  unlock?: { cost: number; unlocking: boolean; onUnlock: () => void; preview?: string; loginRequired?: boolean };
};

export function EpisodeUnprocessedState({ title, description, descriptionHtml, plainText, duration, seek, transcriptReady, processingJob, starting = false, completing, text, onRequestProcess, onRetry, unlock }: Props) {
  if (unlock) {
    return <div className="episode-unprocessed">
      <EpisodeProcessingSurface progress={undefined}
        message={unlock.preview ? `${text("逐字稿预览：", "Transcript preview: ")}${unlock.preview}` : text("这期节目已有人处理完成，解锁后即可阅读逐字稿和 AI 内容。", "Someone has already processed this episode. Unlock it to read the transcript and AI content.")}
        actionLabel={unlock.loginRequired ? text("登录后解锁全文", "Sign in to unlock") : unlock.unlocking ? text("正在解锁…", "Unlocking…") : text(`解锁（${unlock.cost} 积分）`, `Unlock (${unlock.cost} credits)`)}
        onAction={() => unlock.onUnlock()} disabled={unlock.unlocking} text={text} />
      <EpisodeShownotes title={title} description={description} descriptionHtml={descriptionHtml} plainText={plainText} duration={duration} seek={seek} text={text} />
    </div>;
  }
  const processing = starting || Boolean(processingJob && ["PENDING", "RUNNING"].includes(processingJob.status));
  const failed = processingJob && ["FAILED", "STALE"].includes(processingJob.status);
  const progressJob = processingJob || {
    job_id: "starting",
    kind: "ASR_EPISODE_TRANSCRIPTION",
    status: "PENDING" as const,
    stage: "queued" as const,
    activity: "queued" as const,
    progress: 0,
    progress_is_estimate: true,
  };

  return <div className="episode-unprocessed">
    <EpisodeProcessingSurface progress={processing ? unprocessedProgress(progressJob, text) : undefined} completing={completing}
      message={completing ? text("AI 处理已完成，正在载入内容…", "AI processing is complete, loading the content…") : failed
        ? presentProcessingError(processingJob.error_message, text)
        : transcriptReady
          ? text("逐字稿已经完成；完成 AI 处理后会一次性解锁本集工作区。", "The transcript is ready. Finish AI processing to unlock the episode workspace together.")
          : text("这期节目还没有进行处理，你可以成为第一个处理它的人！🥳", "This episode hasn't been requested for processing yet, you can be the first one! 🥳")}
      actionLabel={completing ? text("重新载入", "Reload") : failed && transcriptReady ? text("重试 AI 处理", "Retry AI processing") : failed ? text("重新处理", "Try Again") : text("AI 处理", "AI Process")}
      onAction={completing ? () => window.location.reload() : failed ? onRetry : onRequestProcess} text={text} />
    <EpisodeShownotes title={title} description={description} descriptionHtml={descriptionHtml} plainText={plainText} duration={duration} seek={seek} text={text} />
  </div>;
}

function processingLabel(job: ProcessingJob, text: Props["text"]) {
  const labels: Record<NonNullable<ProcessingJob["activity"]>, string> = {
    queued: text("等待已确认的处理任务", "Waiting for the confirmed processing task"),
    preparing_audio: text("正在准备音频", "Preparing audio"),
    downloading_audio: text("正在下载本集音频", "Downloading episode audio"),
    loading_model: text("正在准备转录", "Preparing transcription"),
    transcribing: text("正在转录音频", "Transcribing audio"),
    finalizing: text("正在整理逐字稿与时间点", "Finalizing transcript and timestamps"),
    cleaning_transcript: text("正在校订逐字稿", "Cleaning the transcript"),
    generating_knowledge: text("正在生成本集内容", "Generating episode content"),
    planning_content: text("正在梳理主题与章节", "Organizing topics and chapters"),
    drafting_content: text("正在提炼要点与生成导图", "Drafting takeaways and mind map"),
    editing_content: text("正在校订本集内容", "Reviewing episode content"),
    summarizing_content: text("正在生成最终总结", "Writing the final summary"),
    publishing_content: text("正在保存处理结果", "Saving the results"),
    completed: text("处理完成", "Processing complete"),
    failed: text("处理未完成", "Processing did not complete"),
  };
  return labels[job.activity || job.stage];
}

function unprocessedProgress(job: ProcessingJob, text: Props["text"]): EpisodeProgressPresentation {
  const label = processingLabel(job, text);
  const running = job.status === "RUNNING";
  const progress = Math.max(0, Math.min(99, job.progress));
  const progressText = job.progress_is_estimate
    ? text(`预计进度 ${progress}%`, `Estimated progress ${progress}%`)
    : `${progress}%`;
  const batchDetail = job.batch_index && job.batch_count
    ? text(`第 ${job.batch_index}/${job.batch_count} 批`, `Batch ${job.batch_index} of ${job.batch_count}`)
    : job.stage_detail || "";
  return { running, label, progress, progressText, message: running
    ? `${label}${batchDetail ? ` · ${batchDetail}` : ""}${text("。你可以离开此页，稍后再回来查看。", ". You can leave this page and check back later.")}`
    : text("这期节目正在等待处理。你可以离开此页，稍后再回来查看。", "The episode is pending processing. You can leave this page and check back later.") };
}

export function TranscriptGeneration({ start }: { start: (trigger: HTMLButtonElement) => void }) {
  const { text } = useLanguage();
  return <section className="transcript-generation-card">
    <div><strong>{text("尚无逐字稿", "No transcript yet")}</strong><span>{text("确认本集 → 准备音频 → 选定 ASR → 生成时间点", "Confirm episode → prepare audio → selected ASR → timestamps")}</span></div>
    <button className="primary-button" onClick={(event) => start(event.currentTarget)}>▶ {text("生成逐字稿", "Generate transcript")}</button>
  </section>;
}

export function TranscriptProcessing({ job, retry }: { job: ProcessingJob; retry: (trigger: HTMLButtonElement) => void }) {
  const { text } = useLanguage();
  const stageLabels: Record<ProcessingJob["stage"], string> = {
    queued: text("等待本地处理", "Waiting for local processing"),
    preparing_audio: text("正在准备音频", "Preparing audio"),
    downloading_audio: text("正在下载本集音频", "Downloading episode audio"),
    loading_model: text("正在准备选定的 ASR", "Preparing the selected ASR"),
    transcribing: text("选定的 ASR 正在转录", "The selected ASR is transcribing"),
    finalizing: text("正在整理逐字稿与时间点", "Finalizing transcript and timestamps"),
    cleaning_transcript: text("正在校订逐字稿", "Cleaning the transcript"),
    generating_knowledge: text("正在生成知识内容", "Generating episode knowledge"),
    completed: text("逐字稿已生成", "Transcript generated"),
    failed: text("处理未完成", "Processing did not complete"),
  };
  const failed = ["FAILED", "STALE"].includes(job.status);
  const batchDetail = job.batch_index && job.batch_count
    ? text(`第 ${job.batch_index}/${job.batch_count} 批`, `Batch ${job.batch_index} of ${job.batch_count}`)
    : job.stage_detail || "";
  const milestones = [
    [12, text("准备", "Prepare")],
    [22, text("音频", "Audio")],
    [38, text("转录", "ASR")],
    [90, text("整理", "Finalize")],
    [100, text("完成", "Done")],
  ] as const;
  return <section className={failed ? "transcript-processing is-failed" : "transcript-processing"} aria-live="polite">
    <div className="transcript-processing-heading">
      <strong>{stageLabels[job.stage]}{batchDetail ? ` · ${batchDetail}` : ""}</strong>
      <span>{failed ? "!" : `${job.progress}%`}</span>
    </div>
    <div className="transcript-progress-track" role="progressbar" aria-label={stageLabels[job.stage]} aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.progress}>
      <span style={{ width: `${job.progress}%` }} />
    </div>
    <ol className="transcript-progress-steps">
      {milestones.map(([point, label], index) => <li key={point} className={job.progress >= point ? "done" : job.progress >= (milestones[index - 1]?.[0] || 0) ? "active" : ""}><span>{label}</span><small>{point}%</small></li>)}
    </ol>
    {failed ? <div className="transcript-processing-error"><span>{job.error_message || text("任务已停止，现有音频和逐字稿不会被删除。", "The job stopped. Existing audio and transcripts were preserved.")}</span><button onClick={(event) => retry(event.currentTarget)}>{text("重新尝试", "Try again")}</button></div> : null}
  </section>;
}

type ConfirmProps = {
  open: boolean;
  episodeTitle: string;
  duration?: number | null;
  asrProfile: ASRProfile | null;
  aiProvider: AIProvider | null;
  loading: boolean;
  busy: boolean;
  error: string;
  includeAI: boolean;
  text: Props["text"];
  onConfirm: () => void;
  onCancel: () => void;
};

function formatDurationHMin(sec: number): string {
  if (!sec || sec <= 0) return "—";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h > 0) return `${h}h ${remM}m`;
  return s > 0 ? `${remM}m ${s}s` : `${remM}m`;
}

export function EpisodeProcessConfirmDialog({ open, duration, asrProfile, aiProvider, loading, busy, error, includeAI, text, onConfirm, onCancel }: ConfirmProps) {
  const [userBalance, setUserBalance] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch("/api/user/credits")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.credits?.balance !== undefined) {
          setUserBalance(Number(data.credits.balance));
        }
      })
      .catch(() => {
        if (active) setUserBalance(100);
      });
    return () => {
      active = false;
    };
  }, [open]);

  const durSec = Math.max(0, Number(duration || 0));
  const durMin = Math.max(1, Math.ceil(durSec / 60));
  const requiredCredits = Math.max(10, Math.round(durMin * 1.6));
  const effectiveBalance = userBalance !== null ? userBalance : 100;
  const sufficient = effectiveBalance >= requiredCredits;
  const remaining = effectiveBalance - requiredCredits;

  const isLocal = asrProfile?.provider_type === "local";
  const isElevenLabs = asrProfile?.provider_type === "elevenlabs";
  const isElevenLabsOverLimit = Boolean(isElevenLabs && duration && duration > 9000);
  const ready = Boolean(asrProfile && (!includeAI || aiProvider) && sufficient);
  const description = asrProfile
    ? text(
        `${isLocal ? "音频将在本机转录" : `音频将发送至 ${asrProfile.display_name} 进行转录`}${includeAI ? `，逐字稿将由 ${aiProvider?.provider_name || "当前 AI 服务"} 生成摘要与导图` : ""}。${!isLocal || includeAI ? "处理可能产生第三方费用。" : ""}`,
        `${isLocal ? "Audio is transcribed on this device" : `Audio is sent to ${asrProfile.display_name} for transcription`}${includeAI ? `, then the transcript is sent to ${aiProvider?.provider_name || "your AI service"} to generate summaries and mindmaps` : ""}.${!isLocal || includeAI ? " Third-party charges may apply." : ""}`,
      )
    : null;

  return (
    <EpisodeProcessConfirmSurface
      open={open}
      title={text("AI 处理确认", "AI Processing Confirmation")}
      description={description}
      ready={ready}
      loading={loading}
      busy={busy}
      error={error}
      text={text}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className="episode-process-credit-card">
        <div className="episode-process-credit-head">
          <span>{text("本期额度核算", "Credit Cost Estimation")}</span>
          <span className="episode-process-credit-badge">
            {text(`当前可用: ${effectiveBalance} 积分`, `Available: ${effectiveBalance} pts`)}
          </span>
        </div>
        <div className="episode-process-credit-grid">
          <div className="episode-process-credit-cell">
            <small>{text("音频时长", "Audio Duration")}</small>
            <strong>{formatDurationHMin(durSec)}</strong>
          </div>
          <div className="episode-process-credit-cell">
            <small>{text("预估扣除", "Estimated Cost")}</small>
            <strong className="is-cost">-{requiredCredits} {text("积分", "pts")}</strong>
          </div>
          <div className="episode-process-credit-cell">
            <small>{text("处理后结余", "Balance After")}</small>
            <strong className={sufficient ? "" : "is-shortage"}>
              {sufficient
                ? `${remaining} pts`
                : text(`缺少 ${requiredCredits - effectiveBalance} 分`, `Short ${requiredCredits - effectiveBalance} pts`)}
            </strong>
          </div>
        </div>
        <div className="episode-process-credit-foot">
          {sufficient ? (
            <span>
              {text(
                "扣除包含语音转录与全套 AI 知识提炼。处理完成后将为您永久解锁并沉淀至公共库（支持首发回本分润）。",
                "Includes ASR and full AI knowledge pipeline. Permanently unlocks the episode with first-publisher revenue share.",
              )}
            </span>
          ) : (
            <div className="episode-process-credit-alert">
              <span>
                {text(
                  `积分不足（缺少 ${requiredCredits - effectiveBalance} 积分）。可通过每日签到打卡获取。`,
                  `Insufficient credits (short ${requiredCredits - effectiveBalance} pts). Check in daily to earn credits.`,
                )}
              </span>
              <Link href="/dashboard/billing" style={{ fontWeight: 600, textDecoration: "underline" }}>
                {text("前往签到", "Check In")}
              </Link>
            </div>
          )}
        </div>
      </div>

      {loading ? (
        <p className="episode-process-status">{text("正在读取 Developer 处理配置…", "Loading the Developer processing configuration…")}</p>
      ) : null}
      {!loading && !asrProfile ? (
        <p className="episode-process-status is-error">
          {text("没有可用的单集处理 ASR。", "No usable ASR is assigned to episode processing.")}{" "}
          <Link href="/dashboard/settings?section=developer&provider=asr">{text("前往 Developer 设置", "Open Developer settings")}</Link>
        </p>
      ) : null}
      {!loading && includeAI && !aiProvider ? (
        <p className="episode-process-status is-error">
          {text("当前 LLM 档案未启用、缺少 Key 或模型。", "The current LLM profile is disabled or missing its key or model.")}{" "}
          <Link href="/dashboard/settings?section=developer&provider=llm">{text("前往 Developer 设置", "Open Developer settings")}</Link>
        </p>
      ) : null}
      {!loading && isElevenLabsOverLimit ? (
        <p className="episode-process-status is-error">
          {text(
            "该单集时长超过 2.5 小时，超出 ElevenLabs 单账号额度上限（10,000 credits / 2h 30m）。请在设置中切换为 AssemblyAI 或本地 ASR。",
            "Episode duration exceeds 2.5 hours, which is above the ElevenLabs single-account quota limit. Please switch to AssemblyAI or Local ASR in Settings.",
          )}{" "}
          <Link href="/dashboard/settings?section=developer&provider=asr">{text("前往设置", "Settings")}</Link>
        </p>
      ) : null}
    </EpisodeProcessConfirmSurface>
  );
}

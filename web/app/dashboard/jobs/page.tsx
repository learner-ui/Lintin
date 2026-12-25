"use client";

import { MemberOnlyPage } from "../../../features/accounts/member-only-page";
import { useEffect, useState } from "react";
import { useLanguage } from "../../../components/LanguageProvider";
import { api, dateLabel } from "../../../lib/api";

type Job = { id: string; episode_id?: number | null; kind: string; status: string; created_at: string; started_at?: string | null; finished_at?: string | null; error_message?: string | null };

function JobsPageBody() {
  const { locale, text } = useLanguage();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const refresh = () => api<Job[]>("/api/jobs").then(setJobs).catch((reason: Error) => setError(reason.message));
    refresh(); const timer = window.setInterval(refresh, 3000); return () => window.clearInterval(timer);
  }, []);
  const statusLabels: Record<string, string> = { PENDING: "待处理", RUNNING: "处理中", RETRY_WAIT: "等待重试", SUCCEEDED: "已完成", FAILED: "失败", STALE: "已过期" };
  const kindLabels: Record<string, string> = { IMPORT_PODCAST: "导入播客", IMPORT_LOCAL_AUDIO: "导入本地音频", LOCAL_ASR_DRAFT: "本地快速转录", FAITHFUL_TRANSCRIPT_AGENT: "忠实转录审校" };
  const statusLabel = (status: string) => locale === "en" ? status.replaceAll("_", " ") : (statusLabels[status] || status);
  const kindLabel = (kind: string) => locale === "en" ? kind.replaceAll("_", " ") : (kindLabels[kind] || kind.replaceAll("_", " "));
  return <div className="jobs-page"><section className="page-title-row"><div><span className="eyebrow">{text("处理进度", "Processing")}</span><h1>{text("处理任务", "Processing jobs")}</h1><p>{text("下载并发受控，本地 ASR 一次只运行一集，避免统一内存争抢。", "Downloads use bounded concurrency, and local ASR processes one episode at a time to protect unified memory.")}</p></div><div className="title-stat"><strong>{jobs.filter((job) => ["PENDING", "RUNNING"].includes(job.status)).length}</strong><span>{text("进行中", "Active")}</span></div></section>{error ? <div className="error-panel">{error}</div> : null}<div className="job-list">{jobs.map((job) => <article key={job.id}><span className={`job-status ${job.status.toLowerCase()}`}>{statusLabel(job.status)}</span><div><strong>{kindLabel(job.kind)}</strong><p>{job.episode_id ? text(`节目 #${job.episode_id} · `, `Episode #${job.episode_id} · `) : ""}{dateLabel(job.created_at, locale)}</p>{job.error_message ? <small>{job.error_message}</small> : null}</div><code>{job.id.slice(0, 10)}</code></article>)}{!jobs.length ? <div className="empty-state"><strong>{text("暂无任务", "No jobs yet")}</strong><p>{text("从首页添加播客或在单集页面启动忠实审校。", "Add a podcast from Home or start a faithful review from an episode.")}</p></div> : null}</div></div>;
}

export default function JobsPage() {
  return <MemberOnlyPage><JobsPageBody /></MemberOnlyPage>;
}

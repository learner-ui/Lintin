"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { hostedMode } from "../features/accounts/hosted-mode";
import { isYouTubeUrl, readYouTubeVideo, YouTubeBrowserReadError, youtubeVideoId, type YouTubeBrowserMetadata } from "../lib/youtube-oembed";
import { useLanguage } from "./LanguageProvider";
import type { ImportVisibility, ImportStep, ImportJob } from "./import-flow-state";
export type { ImportVisibility, ImportStep } from "./import-flow-state";
const finished = new Set(["SUCCEEDED", "FAILED", "STALE"]);

export function useImportJob(url: string, limit: number, failureText: string) {
  const { text } = useLanguage();
  const [step, setStep] = useState<ImportStep>("visibility");
  const [job, setJob] = useState<ImportJob | null>(null);
  const [error, setError] = useState("");
  const launchController = useRef<AbortController | null>(null);
  const launching = useRef(false);
  useEffect(() => () => launchController.current?.abort(), []);

  useEffect(() => {
    if (step !== "progress" || !job || finished.has(job.status)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api<ImportJob>(`/api/jobs/${job.job_id}`, { signal: controller.signal })
        .then(next => {
          if (controller.signal.aborted) return;
          setJob(next);
          if (next.status === "SUCCEEDED") setStep("success");
          if (next.status === "FAILED" || next.status === "STALE") {
            setError(next.error_message || failureText);
            setStep("failed");
          }
        })
        .catch((reason: Error) => {
          if (controller.signal.aborted) return;
          setError(reason.message);
          setStep("failed");
        });
    }, 900);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [job, step, failureText]);

  async function launch(visibility: ImportVisibility) {
    if (launching.current) return;
    launching.current = true;
    const controller = new AbortController();
    launchController.current = controller;
    setStep("progress");
    setError("");
    try {
      const youtube = await readYouTubeForServer(url, controller.signal, text);
      const queued = await api<ImportJob>("/api/podcasts/import", {
        method: "POST", body: JSON.stringify({ url, limit, visibility, ...(youtube ? { youtube } : {}) }), signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setJob(queued);
        if (queued.status === "SUCCEEDED") setStep("success");
        else if (finished.has(queued.status)) {
          setError(queued.error_message || failureText);
          setStep("failed");
        }
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : failureText);
      setStep("failed");
    } finally { launching.current = false; }
  }

  function retry() {
    setError("");
    // A polling failure is not a failed import. Resume the existing job, never POST twice.
    if (job && !finished.has(job.status)) setStep("progress");
    else { setJob(null); setStep("visibility"); }
  }
  return { step, setStep, job, error, launch, retry };
}

/** The hosted server cannot reach YouTube, so this browser reads a video's details for it;
 * local and iOS builds fetch YouTube themselves and send nothing extra. */
async function readYouTubeForServer(
  url: string,
  signal: AbortSignal,
  text: (zh: string, en: string) => string,
): Promise<YouTubeBrowserMetadata | undefined> {
  if (!hostedMode || !isYouTubeUrl(url)) return undefined;
  const videoId = youtubeVideoId(url);
  if (!videoId) {
    throw new Error(text("服务器暂不支持导入 YouTube 频道或播放列表，请粘贴单个视频链接。", "The server cannot import YouTube channels or playlists yet; paste a single video link."));
  }
  try {
    return await readYouTubeVideo(videoId, signal);
  } catch (error) {
    if (!(error instanceof YouTubeBrowserReadError)) throw error;
    throw new Error(error.message === "unavailable"
      ? text("YouTube 上找不到这个视频，或它不允许外部读取。", "YouTube has no such video, or it cannot be read from outside.")
      : text("当前网络无法访问 YouTube。服务器在国内连不到 YouTube，需要由你的浏览器读取视频信息，请确认浏览器能打开 YouTube 后重试。", "This browser cannot reach YouTube. The server cannot either, so your browser must read the video details; check that YouTube opens, then retry."));
  }
}

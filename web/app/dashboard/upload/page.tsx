"use client";

import { MemberOnlyPage } from "../../../features/accounts/member-only-page";
import { AudioUploadForm } from "./audio-upload-form";
import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { useLanguage } from "../../../components/LanguageProvider";
import { api } from "../../../lib/api";
import { useUploadSpaceNote } from "../../../features/accounts/use-upload-space";

type UploadJob = {
  job_id: string;
  status: string;
  stage: string;
  progress: number;
  error_message?: string | null;
};

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const acceptedExtensions = ["mp3", "m4a", "mp4", "wav", "aac", "flac", "ogg"];
const finishedStatuses = new Set(["SUCCEEDED", "FAILED", "STALE"]);

function UploadPageBody() {
  const { text } = useLanguage();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [keywords, setKeywords] = useState("");
  const [speakers, setSpeakers] = useState("");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [job, setJob] = useState<UploadJob | null>(null);
  const [message, setMessage] = useState("");
  const storageNote = useUploadSpaceNote(job?.status);

  useEffect(() => {
    if (!job || finishedStatuses.has(job.status)) return;
    const timer = window.setInterval(() => {
      api<UploadJob>(`/api/jobs/${job.job_id}`)
        .then(setJob)
        .catch((error: Error) => setMessage(error.message));
    }, 1200);
    return () => window.clearInterval(timer);
  }, [job]);

  function chooseFile(nextFile?: File | null) {
    if (!nextFile) return;
    const extension = nextFile.name.split(".").pop()?.toLowerCase() || "";
    if (!acceptedExtensions.includes(extension)) {
      setMessage(text("请选择 MP3、M4A、MP4、WAV、AAC、FLAC 或 OGG 音频。", "Choose an MP3, M4A, MP4, WAV, AAC, FLAC, or OGG audio file."));
      return;
    }
    if (nextFile.size === 0 || nextFile.size > MAX_UPLOAD_BYTES) {
      setMessage(nextFile.size === 0 ? text("不能上传空文件。", "The audio file is empty.") : text("文件超过 500MB 本地上限。", "The file exceeds the 500 MB local limit."));
      return;
    }
    setFile(nextFile);
    setTitle((current) => current || nextFile.name.replace(/\.[^.]+$/, ""));
    setMessage("");
    setJob(null);
    setUploadProgress(0);
  }

  function drop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    chooseFile(event.dataTransfer.files?.[0]);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!file || !title.trim() || busy) return;
    setBusy(true);
    setMessage("");
    setJob(null);
    setUploadProgress(0);
    const form = new FormData();
    form.append("file", file);
    form.append("title", title.trim());
    form.append("description", description.trim());
    form.append("keywords", keywords.trim());
    form.append("speakers", speakers.trim());
    const request = new XMLHttpRequest();
    request.open("POST", "/api/uploads");
    request.upload.addEventListener("progress", (progressEvent) => {
      if (progressEvent.lengthComputable) setUploadProgress(Math.round((progressEvent.loaded / progressEvent.total) * 100));
    });
    request.addEventListener("load", () => {
      try {
        const payload = JSON.parse(request.responseText) as { job_id?: string; status?: string; detail?: string };
        if (request.status < 200 || request.status >= 300 || !payload.job_id) throw new Error(payload.detail || text("上传失败", "Upload failed"));
        setUploadProgress(100);
        setJob({ job_id: payload.job_id, status: payload.status || "PENDING", stage: "queued", progress: 5 });
      } catch (error) {
        setMessage(error instanceof Error ? error.message : text("上传失败", "Upload failed"));
      } finally {
        setBusy(false);
      }
    });
    request.addEventListener("error", () => {
      setBusy(false);
      setMessage(text("上传连接中断，请保留文件并重试。", "The upload connection was interrupted. Keep the file selected and try again."));
    });
    request.send(form);
  }

  const jobLabels: Record<string, string> = {
    queued: text("等待登记本地音频", "Waiting to register local audio"),
    preparing_audio: text("正在读取音频信息", "Reading audio metadata"),
    completed: text("音频已加入资料库", "Audio added to the library"),
    failed: text("音频登记失败", "Audio registration failed"),
  };

  const feedback = busy || job ? {
    status: job?.status.toLowerCase() || "uploading",
    label: job ? jobLabels[job.stage] || job.stage.replaceAll("_", " ") : text("正在上传到本机服务", "Uploading to the local service"),
    detail: job ? text(`任务 ${job.job_id.slice(0, 8)}`, `Job ${job.job_id.slice(0, 8)}`) : `${uploadProgress}%`,
    progress: job ? job.progress : uploadProgress,
    error: job?.error_message,
    href: job ? job.status === "SUCCEEDED" ? "/dashboard/episodes" : "/dashboard/jobs" : undefined,
    linkLabel: job?.status === "SUCCEEDED" ? text("打开资料库", "Open library") : text("查看处理任务", "View processing jobs"),
  } : null;
  return <AudioUploadForm {...{ inputRef, file, title, description, keywords, speakers, dragging, busy, message, feedback,
    setTitle, setDescription, setKeywords, setSpeakers, setDragging, chooseFile, drop, submit }}
    deviceStorageNote={storageNote}
    removeFile={() => { setFile(null); setUploadProgress(0); if (inputRef.current) inputRef.current.value = ""; }} />;
}

export default function UploadPage() {
  return <MemberOnlyPage><UploadPageBody /></MemberOnlyPage>;
}

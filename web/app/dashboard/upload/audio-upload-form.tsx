"use client";

import type { DragEvent, FormEvent, RefObject } from "react";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";

export type UploadFeedback = { status: string; label: string; detail: string; progress?: number; error?: string | null; href?: string; linkLabel?: string };
export type UploadFileDisplay = { name: string; size: number; type: string };

function readableSize(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Shared product form. Platform owners supply file/transport operations, never another DOM/CSS implementation. */
export function AudioUploadForm({ inputRef, file, title, description, keywords, speakers, dragging, busy, message,
  feedback, setTitle, setDescription, setKeywords, setSpeakers, setDragging, chooseFile, removeFile, drop, submit,
  chooseNative, lockFields = false, lockMetadata = false, saveDisabled = false, busyLabel, libraryHref = "/dashboard/episodes", deviceStorageNote }: {
  inputRef: RefObject<HTMLInputElement | null>; file: UploadFileDisplay | null;
  title: string; description: string; keywords: string; speakers: string; dragging: boolean; busy: boolean; message: string;
  feedback: UploadFeedback | null;
  setTitle: (value: string) => void; setDescription: (value: string) => void; setKeywords: (value: string) => void;
  setSpeakers: (value: string) => void; setDragging: (value: boolean) => void;
  chooseFile: (file?: File | null) => void; removeFile: () => void;
  drop: (event: DragEvent<HTMLLabelElement>) => void; submit: (event: FormEvent) => void;
  chooseNative?: () => void; lockFields?: boolean; lockMetadata?: boolean; saveDisabled?: boolean; busyLabel?: string; libraryHref?: string; deviceStorageNote?: string;
}) {
  const { text } = useLanguage();
  return (
    <div className="upload-page">
      <section className="upload-heading">
        <h1>{text("上传音频", "Upload Audio")}</h1>
        <Link href={libraryHref} className="upload-view-all">{text("查看全部上传", "View All Uploads")}</Link>
      </section>

      <form className="audio-upload-form" onSubmit={submit}>
        <div className="upload-field upload-file-field">
          <div className="upload-field-label"><span>{text("音频文件", "Audio File")} <b aria-hidden="true">*</b></span>{file ? <button type="button" disabled={lockFields} onClick={removeFile}><AppIcon name="x" size={15} />{text("移除", "Remove")}</button> : null}</div>
          <label className={dragging ? "audio-drop-zone is-dragging" : file ? "audio-drop-zone has-file" : "audio-drop-zone"} onDragEnter={(event) => { event.preventDefault(); setDragging(true); }} onDragOver={(event) => event.preventDefault()} onDragLeave={() => setDragging(false)} onDrop={drop}>
            <input ref={inputRef} onClick={chooseNative ? event => { event.preventDefault(); chooseNative(); } : undefined} disabled={lockFields} type="file" accept="audio/*,.mp3,.m4a,.mp4,.wav,.aac,.flac,.ogg" onChange={(event) => chooseFile(event.target.files?.[0])} />
            <strong>{file ? file.name : text("拖入音频，或点击选择文件", "Drop audio here, or click to choose")}</strong>
            <p>{file ? `${readableSize(file.size)} · ${file.type || text("本地音频", "local audio")}` : text("MP3、M4A、MP4、WAV、AAC、FLAC 或 OGG，最大 500MB", "MP3, M4A, MP4, WAV, AAC, FLAC, or OGG up to 500 MB")}</p>
          </label>
        </div>

        <label className="upload-field"><span className="upload-field-label">{text("标题", "Title")} <b aria-hidden="true">*</b></span><input disabled={lockFields || lockMetadata} value={title} maxLength={200} required placeholder={text("输入音频标题", "Enter the audio title")} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="upload-field"><span className="upload-field-label">{text("描述", "Description")}</span><textarea disabled={lockFields || lockMetadata} value={description} maxLength={5000} placeholder={text("输入描述（可选）", "Enter a description (optional)")} onChange={(event) => setDescription(event.target.value)} /><small className="upload-field-help">{text("用于描述音频内容的可选字段", "Optional field used to describe the audio content")}</small></label>
        <label className="upload-field"><span className="upload-field-label">{text("关键词", "Keywords")}</span><input disabled={lockFields || lockMetadata} value={keywords} maxLength={1000} placeholder={text("输入用逗号分隔的关键词（可选）", "Enter keywords separated by commas (optional)")} onChange={(event) => setKeywords(event.target.value)} /><small className="upload-field-help">{text("可选字段。多个关键词请用逗号分隔，可为之后的转录提供上下文。", "Optional field. Separate multiple keywords with commas to provide context for later transcription")}</small></label>
        <label className="upload-field"><span className="upload-field-label">{text("说话人", "Speakers")}</span><input disabled={lockFields || lockMetadata} value={speakers} maxLength={1000} placeholder={text("输入用逗号分隔的说话人姓名（可选）", "Enter speaker names separated by commas (optional)")} onChange={(event) => setSpeakers(event.target.value)} /><small className="upload-field-help">{text("可选字段。多个说话人请用逗号分隔，可为之后的说话人识别提供上下文。", "Optional field. Separate multiple speakers with commas to provide context for later speaker identification")}</small></label>

        {feedback ? <section className={`upload-state ${feedback.status}`} aria-live="polite">
          <div><span><AppIcon name={feedback.status === "succeeded" ? "check" : feedback.status === "failed" ? "info" : "rotate-cw"} size={18} /></span><div><strong>{feedback.label}</strong><small>{feedback.detail}</small></div></div>
          <div className="upload-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={feedback.progress}><span style={{ width: `${feedback.progress ?? 0}%` }} /></div>
          {feedback.error ? <p>{feedback.error}</p> : null}
          {feedback.href ? <Link href={feedback.href}>{feedback.linkLabel}{feedback.status === "succeeded" ? <AppIcon name="chevron-right" size={15} /> : null}</Link> : null}
        </section> : null}
        {message ? <p className="upload-message" role="alert"><AppIcon name="info" size={16} />{message}</p> : null}

        <button className="upload-save" disabled={!file || !title.trim() || busy || lockFields || saveDisabled}><AppIcon name="complete" size={16} />{busy ? busyLabel || text("保存中…", "Saving…") : text("保存", "Save")}</button>

        <section className="upload-guidelines">
          <h2>{text("上传说明：", "Upload Guidelines:")}</h2>
          <ul>
            <li>{text("• 本地上传无需订阅。", "• Local uploads are available without a subscription.")}</li>
            <li>{text("• 单个文件最大 500MB。", "• Maximum file size: 500MB")}</li>
            <li>{text("• 支持 MP3、M4A、MP4、WAV、AAC、FLAC 和 OGG。", "• Supported formats: MP3, M4A, MP4, WAV, AAC, FLAC, and OGG")}</li>
            <li>{text("• 不会自动开始 AI 处理；每次处理都需要单独确认。", "• AI processing never starts automatically; each run requires confirmation")}</li>
            <li>{deviceStorageNote || text("• 音频会保留在这台 Mac 上，直到你主动删除。", "• Audio files stay on this Mac until you delete them")}</li>
            <li>{text("• 上传内容仅保存在当前本地工作区。", "• Uploads remain private to this local workspace")}</li>
          </ul>
        </section>
      </form>
    </div>
  );
}

"use client";
import { useRef, useState, type ReactNode, type ComponentType } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { ActionNotice } from "../../../components/ActionNotice";
import { HomeSupportedSourcesDialog } from "../../../components/HomeSupportedSourcesDialog";
import { useLanguage } from "../../../components/LanguageProvider";
import { importSourceUrl } from "../../../lib/import-source";
import "./import.css";

export type ImportFlowProps = { url: string; limit: number; onClose: () => void; onError: (message: string) => void };
const OPML_ACCEPT = ".opml,.xml,text/xml,application/xml";

/** `fileAccept` lets a platform whose picker does not know the `.opml` type list every file (content is still
 * validated by `parseOpml`). */
export function ImportPageSurface({ batch, Flow, opmlDialog, fileAccept = OPML_ACCEPT }: {
  batch: { hasDraft: boolean; error: string; open: () => void; choose: (file: File) => Promise<void> };
  Flow: ComponentType<ImportFlowProps>; opmlDialog?: ReactNode; fileAccept?: string;
}) {
  const { text } = useLanguage();
  const [url, setUrl] = useState("");
  const [review, setReview] = useState<string | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [notice, setNotice] = useState({ message: "", sequence: 0 });
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const errors: Record<string, string> = {
    OPML_SAVE_FAILED: text("无法保存草稿，请检查浏览器存储设置。", "Unable to save this draft. Check browser storage settings."),
    OPML_FILE_TOO_LARGE: text("请选择不超过 2 MB 的 OPML 文件。", "Choose an OPML file no larger than 2 MB."),
    OPML_TOO_MANY: text("每次最多导入 500 个订阅源。", "Import up to 500 feeds at a time."),
    OPML_EMPTY: text("文件中没有 RSS 订阅源。", "No RSS feeds were found in this file."),
    OPML_INVALID_URL: text("文件中包含无效的 RSS 地址。", "The file contains an invalid RSS URL."),
  };
  return <section className="content-import-page">
    <header className="content-import-heading"><h1>{text("导入内容", "Import content")}</h1>
      <p>{text("通过 URL 添加单个来源，或通过 OPML 批量导入播客。", "Add a single source by URL or import podcasts in bulk from OPML.")}</p></header>
    <section className="content-import-url">
      <div className="content-import-card-heading"><div><h2><AppIcon name="chain-link" size={16} />{text("通过 URL 导入", "Import via URL")}</h2>
        <p>{text("导入播客 RSS、YouTube 或小宇宙链接。", "Import a podcast RSS feed, YouTube source, or Xiaoyuzhou link.")}</p></div>
        <button ref={sourceTrigger} type="button" className="content-import-sources" aria-label={text("显示支持的导入来源", "Show supported import sources")} aria-haspopup="dialog" aria-expanded={sourcesOpen} onClick={() => setSourcesOpen(true)}><AppIcon name="circle-question" size={16} /><span>{text("支持的来源", "Supported sources")}</span></button></div>
      <form onSubmit={event => {event.preventDefault(); const value=importSourceUrl(url); setInvalid(!value); if(value) setReview(value);}}>
        <input aria-label={text("导入 URL", "URL to import")} aria-invalid={invalid} placeholder={text("粘贴 RSS、YouTube 或小宇宙链接", "Paste an RSS, YouTube, or Xiaoyuzhou URL")} value={url} onChange={event => {setUrl(event.target.value); setInvalid(false);}} autoCapitalize="none" autoComplete="url" spellCheck={false} inputMode="url" />
        <button ref={reviewTrigger} type="submit" disabled={!url.trim()} className="content-import-primary"><AppIcon name="chain-link" size={16} />{text("检查导入", "Review import")}</button>
      </form>
      {invalid ? <p role="alert" className="content-import-error">{text("请输入完整的 http 或 https 链接。", "Enter a complete HTTP or HTTPS URL.")}</p> : null}
    </section>
    <section className="content-import-opml"><div><h2><AppIcon name="file-up" size={16} />{text("导入 OPML 文件", "Import an OPML file")}</h2>
      <p>{text("在导入前预览和配置，最多支持 500 个播客订阅源。", "Preview and configure up to 500 podcast feeds before importing.")}</p></div>
      <button type="button" className="content-import-choose" onClick={() => batch.hasDraft ? batch.open() : fileInput.current?.click()}><AppIcon name="file-up" size={16} />{batch.hasDraft ? text("继续 OPML 导入", "Continue OPML import") : text("选择 OPML", "Choose OPML")}</button>
      <input ref={fileInput} type="file" hidden accept={fileAccept || undefined} onChange={event => {const file=event.target.files?.[0]; event.target.value=""; if(file) void batch.choose(file);}} />
    </section>
    {batch.error ? <p className="content-import-error" role="alert">{errors[batch.error] || text("无法读取文件，请选择有效的 OPML。", "Unable to read this file. Choose a valid OPML file.")}</p> : null}
    {sourcesOpen ? <HomeSupportedSourcesDialog triggerRef={sourceTrigger} onClose={() => setSourcesOpen(false)} /> : null}
    <ActionNotice message={notice.message} sequence={notice.sequence} />
    {review ? <Flow key={review} url={review} limit={20} onError={message => {setNotice(previous => ({message, sequence: previous.sequence + 1})); setReview(null);}} onClose={() => {setReview(null); requestAnimationFrame(() => reviewTrigger.current?.focus());}} /> : null}
    {opmlDialog}
  </section>;
}

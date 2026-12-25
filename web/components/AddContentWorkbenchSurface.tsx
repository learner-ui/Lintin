"use client";

import { useEffect, useRef, useState, type ComponentType, type ReactNode, type FormEvent } from "react";
import { importSourceUrl } from "../lib/import-source";
import { ActionNotice } from "./ActionNotice";
import { AppIcon } from "./AppIcon";
import { HomeSupportedSourcesDialog } from "./HomeSupportedSourcesDialog";
import type { ImportFlowProps } from "../app/dashboard/import/import-page-surface";
import type { ShellLinkProps } from "./ShellPlatform";
import { useLanguage } from "./LanguageProvider";

type AddMode = "search" | "import";

export type AddContentOptions = { compact?: boolean; page?: boolean; importOnly?: boolean };
export type AddContentPlatform = {
  Link: ComponentType<ShellLinkProps>;
  ImportFlowDialog: ComponentType<ImportFlowProps>;
  navigation: { push: (path: string) => void };
  routeSearch?: string;
  searchUnavailableMessage?: string;
  authorizeImport?: () => boolean;
};

export function AddContentPageFrame({ children }: { children: ReactNode }) {
  return <div className="add-page"><div className="add-page-grid" aria-hidden="true" />{children}</div>;
}

export function AddContentWorkbenchSurface({ compact = false, page = false, importOnly = false,
  Link, ImportFlowDialog, navigation: router, routeSearch, searchUnavailableMessage, authorizeImport,
}: AddContentOptions & AddContentPlatform) {
  const { text } = useLanguage();
  const [mode, setMode] = useState<AddMode>(importOnly ? "import" : "search");
  const [query, setQuery] = useState("");
  const [url, setUrl] = useState("");
  const [limit, setLimit] = useState(20);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [importFlowUrl, setImportFlowUrl] = useState("");
  const [importNotice, setImportNotice] = useState({ message: "", sequence: 0 });
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const supportedButtonRef = useRef<HTMLButtonElement>(null);
  const panelLayout = compact || page;

  useEffect(() => {
    if (!page) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [page]);

  useEffect(() => {
    if (!page) return;
    const params = new URLSearchParams(routeSearch ?? window.location.search);
    if (params.get("tab") !== "import") return;
    const frame = window.requestAnimationFrame(() => {
      setMode("import");
      const requestedUrl = params.get("url");
      if (requestedUrl?.startsWith("http")) setUrl(requestedUrl);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [page, routeSearch]);

  function selectMode(nextMode: AddMode) {
    setMode(nextMode);
    setMessage("");
    if (!compact) window.requestAnimationFrame(() => inputRef.current?.focus());
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    const cleanQuery = query.trim();
    if (!cleanQuery || busy) return;
    if (searchUnavailableMessage) { setMessage(searchUnavailableMessage); return; }
    setBusy(true);
    setMessage("");
    try {
      router.push(`/dashboard/search?q=${encodeURIComponent(cleanQuery)}&tab=episodes`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : text("搜索失败", "Search failed"));
    } finally {
      setBusy(false);
    }
  }

  function importPodcast(importUrl: string) {
    const cleanUrl = importSourceUrl(importUrl);
    if (!cleanUrl || busy || (authorizeImport && !authorizeImport())) return;
    setMessage("");
    setImportFlowUrl(cleanUrl);
  }
  const value = mode === "search" ? query : url;
  const valid = mode === "search" ? query.trim().length > 0 : /^https?:\/\//i.test(url.trim());
  const placeholder = mode === "search"
    ? panelLayout ? text("搜索播客与节目…", "Search podcasts and episodes...") : text("搜索播客名称或创作者…", "Search podcasts or creators…")
    : panelLayout ? text("通过 URL 导入…", "Import via URL...") : text("粘贴 YouTube、小宇宙、Apple Podcasts 或公开 RSS 地址…", "Paste a YouTube, Xiaoyuzhou, Apple Podcasts, or public RSS URL…");
  const modeTabs = <div className="add-mode-tabs" role="tablist" aria-label={text("添加方式", "Add method")}>
    <button type="button" role="tab" aria-selected={mode === "search"} className={mode === "search" ? "active" : ""} disabled={busy} onClick={() => selectMode("search")}><AppIcon name="search" size={panelLayout ? 16 : 15} />{text("搜索", "Search")}</button>
    <button type="button" role="tab" aria-selected={mode === "import"} className={mode === "import" ? "active" : ""} disabled={busy} onClick={() => selectMode("import")}><AppIcon name="link" size={panelLayout ? 16 : 15} />{text("导入", "Import")}</button>
  </div>;
  const supportedButton = <button ref={supportedButtonRef} type="button" className="supported-trigger" onClick={() => setSourcesOpen(true)} aria-label={text("查看支持的来源", "View supported sources")} aria-haspopup="dialog" aria-expanded={sourcesOpen}><AppIcon name={panelLayout ? "circle-question" : "info"} size={panelLayout ? 16 : 15} /></button>;
  const uploadLink = <Link className="upload-entry" href="/dashboard/episodes/upload"><AppIcon name={panelLayout ? "cloud-upload" : "upload"} size={16} />{panelLayout ? text("上传", "Upload") : text("上传音频", "Upload audio")}</Link>;
  const submitButton = <button type="submit" className="add-submit-button" disabled={busy || !valid}>
    {busy && mode === "search" ? <AppIcon className="add-search-spinner" name="loader" size={16} /> : null}
    {busy ? mode === "search" ? text("搜索", "Search") : text("处理中…", "Working…") : mode === "search" ? text("搜索", "Search") : text("导入", "Import")}
    {busy && mode === "search" ? null : <AppIcon name={panelLayout ? "arrow-right" : "chevron-right"} size={16} />}
  </button>;

  const homeModeAction = <Link
    href="/dashboard/import"
    className="home-search-action home-search-import"
  >
    <AppIcon name="chain-link" size={16} />
    {text("导入", "Import")}
  </Link>;
  const homeUploadAction = <Link className="home-search-action home-search-upload" href="/dashboard/episodes/upload">
    <AppIcon name="cloud-upload" size={18} />
    {text("上传", "Upload")}
  </Link>;

  return (
    <section className={page ? "add-content-workbench is-page home-search-workbench" : compact ? "add-content-workbench is-compact home-search-workbench" : "add-content-workbench"} aria-label={text("添加内容", "Add content")}>
      {page ? <h1 key={mode} className="add-page-workbench-title">{mode === "search" ? text("搜索播客与节目", "Search Podcasts & Episodes") : text("通过 URL 导入", "Import via URL")}</h1> : null}
      <form className={compact || page ? "add-content-form home-search-form" : "add-content-form"} onSubmit={mode === "search" ? search : (event) => { event.preventDefault(); importPodcast(url); }}>
        <div className="add-content-input-row">
          {compact ? <Link href="/dashboard/new" className="home-search-entry" aria-label={text("搜索播客与节目", "Search podcasts and episodes")} /> : null}
          <AppIcon name={mode === "search" ? "search" : panelLayout ? "chain-link" : "link"} size={panelLayout ? 16 : 18} />
          <input
            ref={inputRef}
            type={mode === "search" ? "search" : "url"}
            value={value}
            disabled={busy}
            readOnly={compact}
            tabIndex={compact ? -1 : undefined}
            aria-hidden={compact || undefined}
            onChange={(event) => mode === "search" ? setQuery(event.target.value) : setUrl(event.target.value)}
            placeholder={placeholder}
            aria-label={mode === "search" ? text("搜索播客", "Search podcasts") : text("导入播客地址", "Podcast import URL")}
          />
          {compact || page ? submitButton : !panelLayout ? submitButton : null}
        </div>
        {compact || page ? <>
          <span className="add-content-divider" role="none" />
          <div className="add-content-toolbar home-search-toolbar">
            {homeModeAction}
            {homeUploadAction}
          </div>
        </> : panelLayout ? <>
          <span className="add-content-divider" role="none" />
          <div className="add-content-toolbar">
            <div className="add-content-toolbar-primary">
              <div className="add-content-methods">{modeTabs}{page ? null : supportedButton}</div>
              <span className="add-content-toolbar-divider" role="none" />
              {uploadLink}
            </div>
            {submitButton}
          </div>
        </> : <div className="add-content-toolbar">
          {importOnly ? null : modeTabs}
          {mode === "import" ? <label className="import-limit-field"><span>{text("首次同步", "First sync")}</span><select value={limit} onChange={(event) => setLimit(Number(event.target.value))} aria-label={text("首次同步节目数量", "Initial episode count")}><option value="3">3 {text("集", "episodes")}</option><option value="20">20 {text("集", "episodes")}</option><option value="100">100 {text("集", "episodes")}</option></select></label> : null}
          {supportedButton}
          {uploadLink}
        </div>}
      </form>

      {page ? <button ref={supportedButtonRef} type="button" className="page-supported-trigger" onClick={() => setSourcesOpen(true)} aria-haspopup="dialog" aria-expanded={sourcesOpen}><span><AppIcon name="circle-question" size={16} />{text("支持的导入来源", "Supported Import Sources")}</span><AppIcon name="chevron-right" size={16} /></button> : null}

      {message ? <p className="add-content-message" role="status">{message}</p> : null}

      {sourcesOpen ? <HomeSupportedSourcesDialog onClose={() => setSourcesOpen(false)} triggerRef={supportedButtonRef} /> : null}
      <ActionNotice message={importNotice.message} sequence={importNotice.sequence} />
      {importFlowUrl ? <ImportFlowDialog url={importFlowUrl} limit={limit} onError={message => {setImportNotice(previous => ({message, sequence: previous.sequence + 1})); setImportFlowUrl("");}} onClose={() => { setImportFlowUrl(""); window.requestAnimationFrame(() => inputRef.current?.focus()); }} /> : null}
    </section>
  );
}

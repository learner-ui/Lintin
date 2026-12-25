"use client";

import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";

import { FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { useOverlayKeyboard } from "../../../components/ShellPlatform";
import { ListIcon, listIcons } from "./list-icon";
import styles from "./list-editor.module.css";

export type ListKind = "episodes" | "podcasts" | "clips";
export type ListDraft = { name: string; description: string | null; kind: ListKind; icon: string };
type Props = {
  initial?: { name: string; description?: string | null; kind?: ListKind | null; icon?: string };
  kind: ListKind;
  onClose: () => void;
  onSave: (draft: ListDraft, signal: AbortSignal) => Promise<void>;
};

export function ListEditor({ initial, kind: startingKind, onClose, onSave }: Props) {
  const { text } = useLanguage();
  const acquireKeyboard = useOverlayKeyboard();
  const [name, setName] = useState(initial?.name || "");
  const [description, setDescription] = useState(initial?.description || "");
  const [kind, setKind] = useState(initial?.kind || startingKind);
  const [icon, setIcon] = useState(initial?.icon || "list-music");
  const [iconOpen, setIconOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const backdropDismiss = useBackdropDismiss(onClose, true);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const iconRef = useRef<HTMLDialogElement>(null);
  const iconTrigger = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const body = document.body, scrollY = window.scrollY;
    const previousStyle = { overflow: body.style.overflow, position: body.style.position, top: body.style.top, width: body.style.width };
    const keyboard = acquireKeyboard?.();
    body.style.overflow = "hidden";
    if (keyboard) Object.assign(body.style, { position: "fixed", top: `-${scrollY}px`, width: "100%" });
    dialog?.showModal();
    dialog?.querySelector<HTMLHeadingElement>("h2")?.focus({ preventScroll: true });
    return () => {
      request.current?.abort();
      if (dialog?.contains(document.activeElement)) (document.activeElement as HTMLElement)?.blur();
      dialog?.close(); keyboard?.release(); Object.assign(body.style, previousStyle);
      if (keyboard) window.scrollTo({ top: scrollY, behavior: "instant" });
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [acquireKeyboard]);
  useEffect(() => {
    if (iconOpen) {
      iconRef.current?.showModal();
      iconRef.current?.querySelector<HTMLButtonElement>("button[aria-pressed]")?.focus();
    }
  }, [iconOpen]);
  function closeIcons() { setIconOpen(false); requestAnimationFrame(() => iconTrigger.current?.focus()); }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (request.current || !name.trim()) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError("");
    try { await onSave({ name: name.trim(), description: description || null, kind, icon }, controller.signal); if (!controller.signal.aborted) onClose(); }
    catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (!controller.signal.aborted) setBusy(false); request.current = null; }
  }
  const title = initial ? text("编辑列表", "Edit list") : text("新建列表", "Create list");
  return createPortal(<>
    <dialog ref={dialogRef} className={`library-list-dialog ${styles.dialog} ${initial ? styles.edit : ""}`} onCancel={(event) => { event.preventDefault(); onClose(); }} {...backdropDismiss} aria-labelledby="list-editor-title">
      <form onSubmit={save}>
        <button type="button" className="library-list-dialog-close" onClick={onClose} aria-label={text("关闭", "Close")}><AppIcon name="x" size={16} /></button>
        <h2 id="list-editor-title" tabIndex={-1}>{title}</h2>
        <p className={initial ? "sr-only" : styles.description}>{initial ? text("编辑列表基本信息。", "Edit list basic information.") : text("创建列表来整理你的节目、播客或片段。", "Create a list to organize your episodes, podcasts, or clips.")}</p>
        {!initial ? <><span className="library-list-field-label">{text("类型", "Type")}</span><div className="library-list-type-buttons" role="group" aria-label={text("列表类型", "List type")}>
          {(["episodes", "podcasts", "clips"] as const).map((value) => <button type="button" key={value} className={kind === value ? "active" : ""} aria-pressed={kind === value} onClick={() => setKind(value)}><AppIcon name={value === "episodes" ? "disc-3" : value === "podcasts" ? "podcast" : "scissors"} size={16} />{value === "episodes" ? text("节目", "Episodes") : value === "podcasts" ? text("播客", "Podcasts") : text("片段", "Clips")}</button>)}
        </div></> : null}
        <div className="library-list-name-label"><span>{text("图标", "Icon")}</span><label htmlFor="list-editor-name">{text("名称", "Name")}</label><span>{name.length}/50</span></div>
        <div className="library-list-name-row"><button ref={iconTrigger} type="button" aria-label={text("列表图标", "List icon")} aria-haspopup="dialog" onClick={() => setIconOpen(true)}><ListIcon name={icon} /></button><input id="list-editor-name" value={name} onChange={event => setName(event.target.value)} maxLength={50} placeholder={text("列表名称", "List name")} /></div>
        <label className="library-list-description">{text("说明", "Description")}<textarea value={description} onChange={event => setDescription(event.target.value)} maxLength={500} /></label>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        <button type="submit" className="library-list-submit" disabled={busy || !name.trim()}>{busy ? text("正在保存…", "Saving…") : initial ? text("保存", "Save") : text("创建", "Create")}</button>
      </form>
    </dialog>
    {iconOpen ? <dialog ref={iconRef} className={`${styles.dialog} ${styles.icons}`} aria-labelledby="list-icon-title" onCancel={event => { event.preventDefault(); closeIcons(); }}>
      <h2 id="list-icon-title">{text("选择图标", "Choose an icon")}</h2><p className="sr-only">{text("为你的列表选择图标", "Choose an icon for your list")}</p>
      <button type="button" className="library-list-dialog-close" onClick={closeIcons} aria-label={text("关闭", "Close")}><AppIcon name="x" size={16} /></button>
      <div className={styles.iconGrid}>{listIcons.map(value => <button type="button" key={value} aria-label={value} aria-pressed={icon === value} onClick={() => { setIcon(value); closeIcons(); }}><ListIcon name={value} size={24} /></button>)}</div>
    </dialog> : null}
  </>, document.body);
}

"use client";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LibraryActivityIcon } from "../../../components/LibraryActivityIcon";
import { AppIcon } from "../../../components/AppIcon";
import { getDashboardScrollTarget, useDashboardScrollChrome } from "../../../components/DashboardScrollChrome";
import { LibraryNav } from "../../../components/LibraryNav";
import { useLanguage } from "../../../components/LanguageProvider";
import { useLibraryTabRailScroll } from "../../../components/use-library-tab-rail";
import { listDetailHref } from "../../../lib/list-kind";
import { ListEditor, type ListDraft, type ListKind } from "./list-editor";
import { ListIcon } from "./list-icon";
import cards from "./list-cards.module.css";
import { ListDeleteDialog } from "./list-delete-dialog";
import { ListControlDialog } from "./list-control-dialog";

type ListEpisode = { id: number; title: string; episode_image_url?: string | null; podcast_image_url?: string | null };
export type EpisodeList = { preview_images_by_kind?: Partial<Record<ListKind, string[]>>; preview_images?: string[]; kind?: ListKind | null; icon?: string; clip_count?: number; id: number; name: string; description?: string | null; episode_count: number; podcast_count?: number; episodes: ListEpisode[] };
type ListView = "episodes" | "podcasts" | "clips";

function ListArtwork({ list }: { list: EpisodeList }) {
  return <span className={`library-list-art ${cards.icon}`} aria-hidden="true"><ListIcon name={list.icon} /></span>;
}

export type ListsPort = {
  all: (signal: AbortSignal) => Promise<EpisodeList[]>;
  save: (editing: EpisodeList | null, draft: ListDraft, signal: AbortSignal) => Promise<EpisodeList>;
  remove: (id: number, signal: AbortSignal) => Promise<void>;
};
export function ListsContent({ port, view, selectView, renderShare }: {
  port: ListsPort; view: ListView; selectView: (view: ListView) => void;
  renderShare: (id: number, close: () => void) => ReactNode;
}) {
  const { text } = useLanguage();
  const [lists, setLists] = useState<EpisodeList[]>([]);
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [openMenu, setOpenMenu] = useState<number | null>(null);
  const [sharing, setSharing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<EpisodeList | null>(null);
  const [editing, setEditing] = useState<EpisodeList | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const openMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const navigationRef = useRef<HTMLElement>(null);
  const statusToolbarRef = useRef<HTMLDivElement>(null);
  const statusTabsRef = useRef<HTMLDivElement>(null);
  const chromeLabel = text("资料库 / 列表", "Library / Lists");
  const chromeContext = useMemo(() => ({ kind: "text" as const, label: chromeLabel }), [chromeLabel]);
  useDashboardScrollChrome({
    context: chromeContext,
    contextRevealAtChrome: true,
    getScrollTarget: getDashboardScrollTarget,
    stickyAnchorRef: statusToolbarRef,
    titleAnchorRef: navigationRef,
  });
  useLibraryTabRailScroll(statusTabsRef, view);
  const readRequest = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    readRequest.current?.abort();
    const controller = new AbortController(); readRequest.current = controller;
    return Promise.resolve().then(() => {
      if (controller.signal.aborted) return null;
      setRefreshing(true);
      return port.all(controller.signal);
    })
      .then((result) => { if (!controller.signal.aborted && result) { setLists(result); setMessage(""); } })
      .catch((reason: Error) => { if (!controller.signal.aborted) setMessage(reason.message); })
      .finally(() => { if (!controller.signal.aborted) { setLoading(false); setRefreshing(false); } });
  }, [port]);
  const closeCreate = useCallback(() => {
    setCreating(false);
    setEditing(null);
    requestAnimationFrame(() => (editing ? openMenuTriggerRef.current : document.querySelector<HTMLButtonElement>(".library-create-action"))?.focus());
  }, [editing]);

  useEffect(() => { void refresh(); return () => readRequest.current?.abort(); }, [refresh]);

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return lists.filter((list) => (list.kind ? list.kind === view : Number(view === "episodes" ? list.episode_count : view === "podcasts" ? list.podcast_count : list.clip_count) > 0 || (view === "episodes" && !list.episode_count && !list.podcast_count && !list.clip_count))
      && `${list.name} ${list.description || ""}`.toLocaleLowerCase().includes(needle));
  }, [lists, query, view]);

  async function remove(list: EpisodeList, signal: AbortSignal) {
    await port.remove(list.id, signal);
    if (!signal.aborted) setLists(items => items.filter(item => item.id !== list.id));
  }

  function closeListControl() {
    setOpenMenu(null);
    requestAnimationFrame(() => openMenuTriggerRef.current?.focus());
  }

  return (
    <div className="library-page podwise-library-page lists-library-page">
      <LibraryNav ref={navigationRef} onCreateList={() => setCreating(true)} />
      <div ref={statusToolbarRef} className="library-scroll-toolbar lists-scroll-toolbar">
        <button type="button" className="library-refresh" disabled={refreshing} aria-busy={refreshing} onClick={() => void refresh()} aria-label={text("刷新当前列表集合", "Refresh current list collection")}><LibraryActivityIcon kind="refresh" busy={refreshing} /></button>
        <div ref={statusTabsRef} className="library-status-tabs lists-status-tabs" role="tablist" aria-label={text("列表类型", "List types")}>
          {(["episodes", "podcasts", "clips"] as ListView[]).map((value) => <button type="button" role="tab" aria-selected={view === value} key={value} className={view === value ? "active" : ""} onClick={() => selectView(value)}>{value === "episodes" ? text("节目", "Episodes") : value === "podcasts" ? text("播客", "Podcasts") : text("片段", "Clips")}</button>)}
        </div>
      </div>
      <form className="library-single-search lists-library-search" onSubmit={(event) => { event.preventDefault(); setQuery(queryDraft); void refresh(); }}>
        <label><AppIcon name="search" size={18} /><span className="sr-only">{text("名称", "Name")}</span><input value={queryDraft} onChange={(event) => setQueryDraft(event.target.value)} placeholder={text("名称", "Name")} /></label>
        <button type="submit" disabled={refreshing} aria-busy={refreshing} aria-label={text("提交搜索", "Submit search")}><LibraryActivityIcon kind="search" busy={refreshing} /></button>
      </form>

      {message ? <p className="library-inline-state is-error" role="status">{message}</p> : null}
      {loading ? <div className="library-inline-state" role="status">{text("正在读取列表…", "Loading lists…")}</div> : <div className={`library-lists-list ${cards.grid}`}>
        {visible.map((list) => <article className={`library-list-row ${cards.card}`} key={list.id}>
          <Link href={listDetailHref(list.id, view)} className={`library-list-main ${cards.main}`}>
            <span className={cards.badges}>
              <span className={cards.kind}><AppIcon name={view === "podcasts" ? "podcast" : view === "clips" ? "scissors" : "disc"} size={12} />{view === "podcasts" ? text("播客", "PODCASTS") : view === "clips" ? text("片段", "CLIPS") : text("节目", "EPISODES")}</span>
              <span className={cards.covers}><span className={cards.count}>{view === "podcasts" ? list.podcast_count || 0 : view === "clips" ? list.clip_count || 0 : list.episode_count}</span>{(list.preview_images_by_kind?.[view] || (list.kind === view ? list.preview_images : undefined) || (view === "episodes" ? list.episodes.map(item => item.episode_image_url || item.podcast_image_url).filter((image): image is string => !!image) : [])).slice(0, 4).map((image, index) => <img key={`${image}-${index}`} src={image} alt="" />)}</span>
            </span>
            <ListArtwork list={list} />
            <span className={cards.copy}><strong>{list.name}</strong></span>
          </Link>
          <div className={`library-list-row-menu ${cards.menu}`}>
            <button type="button" className={`library-list-menu-trigger ${cards.trigger}`} aria-expanded={openMenu === list.id} aria-haspopup="dialog" aria-label={text(`${list.name}的操作`, `Actions for ${list.name}`)} onClick={(event) => { openMenuTriggerRef.current = event.currentTarget; setOpenMenu(openMenu === list.id ? null : list.id); }}><AppIcon name="ellipsis-vertical" size={16} /></button>

          </div>
        </article>)}
        {!visible.length ? <div className={`library-reference-empty lists-reference-empty ${cards.empty}`}><AppIcon name="list-end" size={32} /><p>{view === "episodes" ? query ? text("没有匹配的列表。", "No matching lists.") : text("创建你的第一个列表。", "Create your first list.") : view === "podcasts" ? text("还没有包含播客的列表。", "No lists contain podcasts yet.") : text("这里还没有这种类型的列表。", "No lists of this type yet.")}</p></div> : null}
      </div>}

      {sharing != null ? renderShare(sharing, () => setSharing(null)) : null}
      {deleting ? <ListDeleteDialog onClose={() => { setDeleting(null); requestAnimationFrame(() => openMenuTriggerRef.current?.focus()); }} onDelete={signal => remove(deleting, signal)} /> : null}
      {openMenu != null && lists.find(list => list.id === openMenu) ? <ListControlDialog list={lists.find(list => list.id === openMenu)!} kind={view} onClose={closeListControl} onEdit={() => { const list = lists.find(item => item.id === openMenu); closeListControl(); if (list) { setEditing(list); setCreating(true); } }} onShare={async () => { setSharing(openMenu); closeListControl(); }} onDelete={async () => { setDeleting(lists.find(list => list.id === openMenu)!); closeListControl(); }} /> : null}

      {creating ? <ListEditor initial={editing || undefined} kind={view} onClose={closeCreate} onSave={async (draft, signal) => {
        readRequest.current?.abort();
        setLoading(false);
        const saved = await port.save(editing, draft, signal);
        if (signal.aborted) return;
        setLists(items => editing ? items.map(item => item.id === saved.id ? saved : item) : [saved, ...items]);
        if (!editing) { selectView(draft.kind); setQuery(""); setQueryDraft(""); }
        setMessage("");
      }} /> : null}
    </div>
  );
}

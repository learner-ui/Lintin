"use client";
import { useRequireMember } from "../../../../features/accounts/member-action";

import type { ListDraft } from "../../lists/list-editor";
import { transcriptClipRange } from "../../../../lib/transcript-clip-range";
import { validateAIProviderSettingsList } from "../../../../lib/api-response-validators";
import { episodeCoverUrl } from "../../../../lib/episode-presentation";

import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { api, timeLabel } from "../../../../lib/api";
import type { ClipReviewItem } from "../../../../components/PlayerProvider";
import { createOptimisticSequencer } from "../../../../features/optimistic/optimistic-mutation";
import type { PlayerQueueAddition } from "../../../../features/player/player-types";
import type { AIProvider, EpisodeDetail, NamedList } from "./episode-types";
import type { TranscriptSentence } from "./transcript/transcript-types";

type WorkspaceText = (chinese: string, english: string) => string;

type WorkspacePlayerPort = {
  refreshQueue: () => Promise<void>;
  addToQueue: (episodeId: number, position: "next" | "end") => Promise<void>;
  showQueueAddition: (item: PlayerQueueAddition) => void;
};

type UseEpisodeWorkspaceActionsOptions = {
  episodeId: number;
  detail: EpisodeDetail | null;
  setDetail: Dispatch<SetStateAction<EpisodeDetail | null>>;
  refreshDetail: () => Promise<EpisodeDetail | undefined>;
  player: WorkspacePlayerPort;
  text: WorkspaceText;
  notify: (message: string, details?: { description?: string; clipId?: string }) => void;
  notifyError: (message: string) => void;
  listTriggerRef: RefObject<HTMLButtonElement | null>;
};

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function useEpisodeWorkspaceActions({
  episodeId,
  detail,
  setDetail,
  refreshDetail,
  player,
  text,
  notify,
  notifyError,
  listTriggerRef,
}: UseEpisodeWorkspaceActionsOptions) {
  const requireMember = useRequireMember();
  const [listOpen, setListOpen] = useState(false);
  const [listBusy, setListBusy] = useState(false);
  const [lists, setLists] = useState<NamedList[]>([]);
  const clipRequest = useRef<AbortController | null>(null);
  const stateSequencer = useRef(createOptimisticSequencer());
  const committedStateRef = useRef<{ episodeId: number; state: EpisodeDetail["state"] } | null>(null);
  useEffect(() => {
    if (detail && committedStateRef.current?.episodeId !== detail.episode.id) {
      committedStateRef.current = { episodeId: detail.episode.id, state: detail.state };
    }
  }, [detail]);
  useEffect(() => {
    const sequencer = stateSequencer.current;
    return () => {
      clipRequest.current?.abort();
      clipRequest.current = null;
      sequencer.abortAll();
    };
  }, [episodeId]);

  const updateState = useCallback(async (values: Record<string, unknown>): Promise<boolean> => {
    if (!requireMember() || !detail) return false;
    if (committedStateRef.current?.episodeId !== episodeId) {
      committedStateRef.current = { episodeId, state: detail.state };
    }
    const optimisticPatch: Partial<EpisodeDetail["state"]> = {};
    if (typeof values.starred === "boolean") optimisticPatch.starred = values.starred ? 1 : 0;
    if (typeof values.completed === "boolean") optimisticPatch.completed = values.completed ? 1 : 0;
    if (typeof values.is_read === "boolean") optimisticPatch.is_read = values.is_read ? 1 : 0;
    const hasOptimisticToggle = Object.keys(optimisticPatch).length > 0;
    const tx = stateSequencer.current.begin();
    if (hasOptimisticToggle) {
      setDetail((current) => current?.episode.id === episodeId
        ? { ...current, state: { ...current.state, ...optimisticPatch } }
        : current);
    }
    try {
      const state = await api<EpisodeDetail["state"]>(`/api/episodes/${episodeId}/state`, {
        method: "PUT",
        signal: tx.signal,
        body: JSON.stringify(values),
      });
      if (tx.signal.aborted) return false;
      if (tx.shouldAdvanceCommitted()) {
        const previousRead = committedStateRef.current?.episodeId === episodeId
          ? committedStateRef.current.state.is_read
          : detail.state.is_read;
        committedStateRef.current = {
          episodeId,
          state: { ...state, is_read: "is_read" in values ? state.is_read : previousRead },
        };
        tx.markCommitted();
      }
      if (tx.isLatest()) {
        setDetail((current) => current?.episode.id === episodeId ? {
          ...current, state: { ...state, is_read: "is_read" in values ? state.is_read : current.state.is_read },
        } : current);
      }
      if (Object.prototype.hasOwnProperty.call(values, "queued")) void player.refreshQueue();
      return true;
    } catch (error) {
      if (tx.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return false;
      if (hasOptimisticToggle && tx.isLatest() && committedStateRef.current?.episodeId === episodeId) {
        const rollback = committedStateRef.current.state;
        setDetail((current) => current?.episode.id === episodeId ? { ...current, state: rollback } : current);
      }
      notifyError(errorMessage(error, text("状态更新失败", "Failed to update status")));
      return false;
    } finally {
      tx.finish();
    }
  }, [detail, episodeId, notifyError, player, setDetail, text, requireMember]);

  const queueEpisode = useCallback(async (position: "next" | "end") => {
    if (!requireMember() || !detail) return;
    try { await player.addToQueue(episodeId, position); }
    catch (error) { notifyError(errorMessage(error, "无法更新播放队列")); return; }
    player.showQueueAddition({
      imageUrl: episodeCoverUrl(detail.episode),
      label: detail.episode.podcast_title || detail.title,
    });
  }, [detail, player, episodeId, requireMember, notifyError]);

  const refreshLists = useCallback(async () => {
    if (!requireMember()) return;
    setLists(await api<NamedList[]>("/api/lists"));
  }, [requireMember]);

  const closeListPicker = useCallback(() => {
    setListOpen(false);
    setListBusy(false);
    window.requestAnimationFrame(() => listTriggerRef.current?.focus());
  }, [listTriggerRef]);

  const openListPicker = useCallback(async (trigger: HTMLButtonElement) => {
    if (!requireMember()) return;
    try {
      listTriggerRef.current = trigger;
      await refreshLists();
      setListOpen(true);
    } catch (error) {
      notifyError(errorMessage(error, text("列表读取失败", "Failed to load lists")));
    }
  }, [listTriggerRef, notifyError, refreshLists, text, requireMember]);

  const assignList = useCallback(async (list: NamedList | null) => {
    if (!detail) return;
    setListBusy(true);
    try {
      if (list) {
        await api(`/api/lists/${list.id}/episodes/${episodeId}`, { method: "PUT" });
      } else {
        await updateState({ list_name: null });
      }
      await refreshDetail();
      closeListPicker();
    } catch (error) {
      setListBusy(false);
      notifyError(errorMessage(error, text("列表更新失败", "Could not update list")));
    }
  }, [closeListPicker, detail, episodeId, notifyError, refreshDetail, text, updateState]);

  const createList = useCallback(async (draft: ListDraft, signal: AbortSignal) => {
    const created = await api<NamedList>("/api/lists", {
      method: "POST", signal,
      body: JSON.stringify(draft),
    });
    await refreshLists();
    return created;
  }, [refreshLists]);

  const deleteHighlight = useCallback(async (id: number) => {
    try {
      await api(`/api/highlights/${id}`, { method: "DELETE" });
      await refreshDetail();
    } catch (error) {
      notifyError(errorMessage(error, text("高亮删除失败", "Failed to delete highlight")));
    }
  }, [notifyError, refreshDetail, text]);

  const shareEpisode = useCallback(async () => {
    const share = {
      title: detail?.title || text("播客单集", "Podcast episode"),
      text: `${detail?.episode.podcast_title || text("播客", "Podcast")} · ${detail?.title || ""}`,
      url: window.location.href,
    };
    try {
      if (navigator.share) {
        await navigator.share(share);
        notify(text("分享面板已打开。", "Share sheet opened."));
      } else {
        await navigator.clipboard.writeText(share.url);
        notify(text("单集链接已复制。", "Episode link copied."));
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      notifyError(text("无法打开分享面板，请复制浏览器地址。", "Could not open the share sheet. Please copy the browser URL."));
    }
  }, [detail, notify, notifyError, text]);

  const clipExcerpt = useCallback((clip: EpisodeDetail["clips"][number]) => {
    const sentenceText = detail?.sentences
      .filter((sentence) => sentence.end_seconds >= clip.start_seconds && sentence.start_seconds <= clip.end_seconds)
      .map((sentence) => sentence.text.trim())
      .filter(Boolean)
      .join(" ");
    if (sentenceText) return sentenceText;
    return detail?.segments
      .filter((segment) => segment.end_seconds >= clip.start_seconds && segment.start_seconds <= clip.end_seconds)
      .map((segment) => segment.text.trim())
      .filter(Boolean)
      .join(" ") || clip.title;
  }, [detail]);

  const reviewItem = useCallback((clip: EpisodeDetail["clips"][number]): ClipReviewItem => ({
    id: clip.id,
    episodeId,
    title: clip.title,
    episodeTitle: detail?.title || "",
    podcastTitle: detail?.episode.podcast_title || "",
    imageUrl: (detail ? episodeCoverUrl(detail.episode) : undefined),
    durationSeconds: Math.max(.5, clip.end_seconds - clip.start_seconds),
  }), [detail, episodeId]);

  const deleteClip = useCallback(async (clip: EpisodeDetail["clips"][number], signal?: AbortSignal) => {
    await api(`/api/clips/${clip.id}`, { method: "DELETE", signal });
    if (signal?.aborted) return;
    setDetail((current) => current ? { ...current, clips: current.clips.filter((item) => item.id !== clip.id) } : current);
    notify(text(`“${clip.title}”已从本机删除。`, `“${clip.title}” was deleted from this device.`));
  }, [notify, setDetail, text]);

  const setClipList = useCallback(async (clip: EpisodeDetail["clips"][number], list: NamedList | null) => {
    if (list) await api(`/api/lists/${list.id}/clips/${clip.id}`, { method: "PUT" });
    else await api(`/api/clips/${clip.id}/list`, { method: "DELETE" });
    setDetail((current) => current ? {
      ...current,
      clips: current.clips.map((item) => item.id === clip.id
        ? { ...item, list_id: list?.id ?? null, list_name: list?.name ?? null }
        : item),
    } : current);
    notify(list ? text(`已加入“${list.name}”。`, `Added to “${list.name}”.`) : text("已从列表移除。", "Removed from list."));
  }, [notify, setDetail, text]);

  const exportClips = useCallback(async (format: "readwise" | "notion" | "markdown") => {
    if (format !== "markdown") {
      notify(text(`${format === "readwise" ? "Readwise" : "Notion"} DEMO 尚未连接；没有发送任何数据。`, `${format === "readwise" ? "Readwise" : "Notion"} DEMO is not connected. No data was sent.`));
      return;
    }
    if (!detail?.clips.length) return;
    const markdown = [`# ${detail.title} - Clips`, "", ...detail.clips.flatMap((clip) => [
      `## ${clip.title}`,
      "",
      `${timeLabel(clip.start_seconds)} - ${timeLabel(clip.end_seconds)}`,
      "",
      clipExcerpt(clip),
      "",
    ])].join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
    link.download = `${detail.title.replace(/[\\/:*?"<>|]/g, "-")}-clips.md`;
    link.click();
    URL.revokeObjectURL(link.href);
    notify(text("片段 Markdown 已导出。", "Clip Markdown exported."));
  }, [clipExcerpt, detail, notify, text]);

  const createSentenceClip = useCallback(async (sentence: TranscriptSentence, contextual = false) => {
    if (!requireMember() || clipRequest.current) return;
    const request = new AbortController();
    clipRequest.current = request;
    try {
      const providers = await api<AIProvider[]>("/api/ai/providers", { signal: request.signal }, validateAIProviderSettingsList);
      const provider = providers.find(item => item.is_active && item.enabled && item.has_api_key && item.model);
      if (!provider) throw new Error(text("请先在设置中配置并启用模型服务，才能剪切并自动生成摘要。", "Configure and enable a model in Settings before cutting with automatic summary."));
      const range = contextual
        ? await api<{ start_seconds: number; end_seconds: number }>(`/api/episodes/${episodeId}/clip-range`, {
          method: "POST", signal: request.signal,
          body: JSON.stringify({ confirmed: true, anchor_id: sentence.id, provider_id: provider.id }),
        })
        : transcriptClipRange(sentence);
      if (request.signal.aborted) return;
      if (!Number.isFinite(range.start_seconds) || !Number.isFinite(range.end_seconds) || range.start_seconds < 0 || range.end_seconds <= range.start_seconds) throw new Error(text("选段范围无效，请重试。", "Invalid clip range; please retry."));
      const created = await api<EpisodeDetail["clips"][number] & { summary_status?: string; summary_error?: string }>("/api/clips", {
        method: "POST",
        signal: request.signal,
        body: JSON.stringify({
          episode_id: episodeId,
          ...range,
          auto_summary: { confirmed: true, provider_id: provider.id, request_id: crypto.randomUUID() },
          title: sentence.text.replace(/\s+/g, " ").slice(0, 36),
        }),
      });
      if (request.signal.aborted) return;
      notify(text("片段已创建", "Clip created"), { description: created.summary_status === "RUNNING" ? text("片段正在处理，摘要将自动生成。", "Your clip is being processed and summarized.") : created.summary_error || text("片段已就绪。", "Your clip is ready."), clipId: created.id });
      setDetail((current) => current?.episode.id === episodeId ? { ...current, clips: [created, ...current.clips] } : current);
    } catch (error) {
      if (!request.signal.aborted) notifyError(errorMessage(error, text("片段生成失败", "Failed to create clip")));
    } finally {
      if (clipRequest.current === request) clipRequest.current = null;
    }
  }, [episodeId, notify, notifyError, setDetail, text, requireMember]);

  return {
    assignList,
    clipExcerpt,
    closeListPicker,
    createList,
    createSentenceClip,
    deleteClip,
    deleteHighlight,
    exportClips,
    listBusy,
    listOpen,
    lists,
    openListPicker,
    queueEpisode,
    refreshLists,
    reviewItem,
    setClipList,
    shareEpisode,
    updateState,
  };
}

export type { UseEpisodeWorkspaceActionsOptions };

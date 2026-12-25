"use client";
import { useMemo } from "react";
import { useRequireMember } from "../../../../features/accounts/member-action";
import { usePublicBrowsing } from "../../../../features/accounts/session-context";
import { api } from "../../../../lib/api";
import { invalidateDiscoveryCache } from "../../../../features/discovery/use-discovery-cache";
import { PodcastDetailActionsSurface, type PodcastDetailActionsProps, type PodcastDetailActionPort } from "./podcast-detail-actions-surface";
export type { PodcastActionData } from "./podcast-detail-types";
const port: PodcastDetailActionPort = {
  update: async (podcast, update, signal) => {
    const updated = await api<PodcastDetailActionsProps["podcast"]>(`/api/podcasts/${podcast.id}/state`, { method: "PUT", body: JSON.stringify(update), signal });
    invalidateDiscoveryCache();
    return updated;
  },
  lists: signal => api("/api/lists", { signal }),
  assign: async (podcast, list, signal) => {
    if (list) await api(`/api/lists/${list.id}/podcasts/${podcast.id}`, { method: "PUT", signal });
    else await api(`/api/podcasts/${podcast.id}/list`, { method: "DELETE", signal });
    const refreshed = await api<PodcastDetailActionsProps["podcast"]>(`/api/podcasts/${podcast.id}`, { signal });
    invalidateDiscoveryCache();
    return refreshed;
  },
  create: (draft, signal) => api("/api/lists", { method: "POST", signal, body: JSON.stringify(draft) }),
  copy: podcast => navigator.clipboard.writeText(podcast.feed_url),
  share: async podcast => {
    const url = window.location.href;
    if (navigator.share) await navigator.share({ title: podcast.title, url });
    else await navigator.clipboard.writeText(url);
  },
};
export function PodcastDetailActions(props: PodcastDetailActionsProps) {
  const requireMember = useRequireMember();
  const guest = usePublicBrowsing();
  const guarded = useMemo<PodcastDetailActionPort>(() => ({
    ...port,
    copy: podcast => {
      if (!podcast.feed_url && !requireMember()) return Promise.reject(new Error("请先登录。"));
      return port.copy(podcast);
    },
    update: (...args) => { if (!requireMember()) return Promise.reject(new Error("请先登录。")); return port.update(...args); },
    lists: (...args) => { if (!requireMember()) return Promise.reject(new Error("请先登录。")); return port.lists(...args); },
    assign: (...args) => { if (!requireMember()) return Promise.reject(new Error("请先登录。")); return port.assign(...args); },
    create: (...args) => { if (!requireMember()) return Promise.reject(new Error("请先登录。")); return port.create(...args); },
  }), [requireMember]);
  return <PodcastDetailActionsSurface {...props} guest={guest} port={guarded} />;
}

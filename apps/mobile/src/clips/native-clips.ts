import { activeCloudOrigin, activeCloudScope, cloudApi, cloudShareItem, requireCloudDevice } from '../cloud/cloud-client';
import {
  clearCloudEpisodeDetailCache,
  fetchCloudEpisodeDetail,
  invalidateCloudEpisodeDetailAfterMutation,
} from '../cloud/cloud-episode-detail';
import { registerCloudScopeClearHandler } from '../cloud/cloud-persistent-cache';
import {
  defaultCloudProviderConfig,
  effectiveAIProvider,
  isProviderConfigStaleError,
} from '../cloud/cloud-provider-config';
import { mapCloudClip, mapCloudClipDetail } from '../cloud/cloud-library-mappers';
import { notifyLibraryPatched, shareDeviceTextFile } from '../library/native-library';
import { createClipClient, type ClipBridge } from './clip-client';
import { CLIPS_CACHE_TTL_MS, createCloudClipsCache } from './cloud-clips-cache';

export { CLIPS_CACHE_TTL_MS };

function reply(value: unknown) {
  return { value };
}

const cloudClipsCache = createCloudClipsCache({
  readScope: activeCloudScope,
  fetchClips: () => cloudApi<Array<Record<string, unknown>>>('/api/clips?limit=500'),
});

registerCloudScopeClearHandler(() => {
  cloudClipsCache.clear({ memoryOnly: true });
});

export function clearCloudClipsCache(): void {
  cloudClipsCache.clear();
}

function invalidateClipEpisodeOrAll(clipID: string): void {
  const knownEpisodeID = cloudClipsCache.episodeIDForClip(clipID);
  clearCloudClipsCache();
  if (knownEpisodeID) {
    invalidateCloudEpisodeDetailAfterMutation(knownEpisodeID);
  } else {
    clearCloudEpisodeDetailCache();
  }
}

const bridge: ClipBridge = {
  async list({ limit, beforeID, listID }) {
    const { list } = await cloudClipsCache.read();
    let filtered = list;
    if (listID !== undefined) {
      filtered = filtered.filter(clip => clip.list_id === listID);
    }
    if (beforeID) {
      const index = filtered.findIndex(clip => clip.id === beforeID);
      filtered = index >= 0 ? filtered.slice(index + 1) : [];
    }
    return reply(filtered.slice(0, limit));
  },

  async byIDs({ ids }) {
    if (!ids.length) return reply([]);
    const { byID } = await cloudClipsCache.read();
    return reply(ids.flatMap(id => {
      const found = byID.get(id);
      return found ? [found] : [];
    }));
  },

  async episodeClips({ episodeID }) {
    const detail = await fetchCloudEpisodeDetail(episodeID);
    const episode = detail.episode ?? {};
    const podcastID = Number(episode.podcast_id ?? 0);
    const episodeTitle = typeof episode.title === 'string' ? episode.title : '';
    const podcastTitle = typeof episode.podcast_title === 'string' ? episode.podcast_title : '';
    const episodeImageUrl = typeof episode.episode_image_url === 'string' ? episode.episode_image_url : null;
    const podcastImageUrl = typeof episode.podcast_image_url === 'string' ? episode.podcast_image_url : null;

    const clips = (Array.isArray(detail.clips) ? detail.clips : []).map(raw => mapCloudClip({
      ...raw,
      podcast_id: Number(raw.podcast_id ?? 0) > 0 ? raw.podcast_id : podcastID,
      episode_title: typeof raw.episode_title === 'string' && raw.episode_title ? raw.episode_title : episodeTitle,
      podcast_title: typeof raw.podcast_title === 'string' && raw.podcast_title ? raw.podcast_title : podcastTitle,
      episode_image_url: raw.episode_image_url ?? episodeImageUrl,
      podcast_image_url: raw.podcast_image_url ?? podcastImageUrl,
    }));
    return reply(clips);
  },

  async detail({ id }) {
    const raw = await cloudApi<Record<string, unknown>>(`/api/clips/${encodeURIComponent(id)}`);
    const mapped = mapCloudClipDetail(raw, id);
    const clip = mapCloudClip(raw);
    return reply({
      clip,
      sentences: mapped.sentences,
      source_layer: mapped.source_layer,
      ...(mapped.paragraph_ids ? { paragraph_ids: mapped.paragraph_ids } : {}),
    });
  },

  async create({ episodeID, startSeconds, endSeconds, title, requestID, capabilityID }) {
    const providerID = /^\d+$/.test(capabilityID) ? Number(capabilityID) : null;
    const sendCreate = (activeProviderID: number | null) => cloudApi<Record<string, unknown>>('/api/clips', {
      method: 'POST',
      body: {
        episode_id: episodeID,
        start_seconds: startSeconds,
        end_seconds: endSeconds,
        title: title.trim() || 'Clip',
        ...(activeProviderID && Number.isSafeInteger(activeProviderID) && activeProviderID > 0
          ? { auto_summary: { confirmed: true, provider_id: activeProviderID, request_id: requestID } }
          : {}),
      },
    });
    let created: Record<string, unknown>;
    try {
      created = await sendCreate(providerID);
    } catch (error) {
      if (!isProviderConfigStaleError(error)) throw error;
      defaultCloudProviderConfig.invalidateAI();
      const refreshed = effectiveAIProvider(await defaultCloudProviderConfig.readAIProviders({ force: true }));
      if (!refreshed || refreshed.id === providerID) throw error;
      created = await sendCreate(refreshed.id);
    }
    const createdID = typeof created?.id === 'string' ? created.id : '';
    if (!createdID) throw new Error('云端未返回片段标识。');
    const full = await cloudApi<Record<string, unknown>>(`/api/clips/${encodeURIComponent(createdID)}`);
    const clip = mapCloudClip(full);
    clearCloudClipsCache();
    invalidateCloudEpisodeDetailAfterMutation(episodeID);
    notifyLibraryPatched();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pnlab:credits-updated'));
    }
    return reply({
      clip,
      summary_status: typeof created.summary_status === 'string'
        ? created.summary_status
        : typeof full.summary_status === 'string'
          ? full.summary_status
          : 'NOT_STARTED',
      summary_error: typeof created.summary_error === 'string' ? created.summary_error : null,
    });
  },

  async delete({ id }) {
    await cloudApi(`/api/clips/${encodeURIComponent(id)}`, { method: 'DELETE' });
    invalidateClipEpisodeOrAll(id);
    notifyLibraryPatched();
    return reply(id);
  },

  async move({ id, listID }) {
    await cloudApi(`/api/lists/${listID}/clips/${encodeURIComponent(id)}`, { method: 'PUT' });
    invalidateClipEpisodeOrAll(id);
    notifyLibraryPatched();
    return reply({ id: listID });
  },

  async removeFromList({ id }) {
    await cloudApi(`/api/clips/${encodeURIComponent(id)}/list`, { method: 'DELETE' });
    invalidateClipEpisodeOrAll(id);
    notifyLibraryPatched();
    return reply(id);
  },

  async summaryState({ id }) {
    const state = await cloudApi<Record<string, unknown>>(`/api/clips/${encodeURIComponent(id)}/summary`);
    return reply(state);
  },

  async generateSummary({ id, requestID, capabilityID }) {
    const providerID = Number(capabilityID);
    if (!Number.isSafeInteger(providerID) || providerID <= 0) {
      throw new Error('当前云端 AI 模型配置无效。');
    }
    const sendSummary = (activeProviderID: number) => cloudApi<Record<string, unknown>>(`/api/clips/${encodeURIComponent(id)}/summary`, {
      method: 'POST',
      body: {
        confirmed: true,
        provider_id: activeProviderID,
        request_id: requestID,
      },
    });
    let state: Record<string, unknown>;
    try {
      state = await sendSummary(providerID);
    } catch (error) {
      if (!isProviderConfigStaleError(error)) throw error;
      defaultCloudProviderConfig.invalidateAI();
      const refreshed = effectiveAIProvider(await defaultCloudProviderConfig.readAIProviders({ force: true }));
      if (!refreshed || refreshed.id === providerID) throw error;
      state = await sendSummary(refreshed.id);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pnlab:credits-updated'));
    }
    return reply(state);
  },

  async planRange({ episodeID, anchorID, capabilityID }) {
    const providerID = Number(capabilityID);
    if (!Number.isSafeInteger(providerID) || providerID <= 0) {
      throw new Error('当前云端 AI 模型配置无效。');
    }
    const sendPlan = (activeProviderID: number) => cloudApi<Record<string, unknown>>(`/api/episodes/${episodeID}/clip-range`, {
      method: 'POST',
      body: {
        confirmed: true,
        anchor_id: anchorID,
        provider_id: activeProviderID,
      },
    });
    let planned: Record<string, unknown>;
    try {
      planned = await sendPlan(providerID);
    } catch (error) {
      if (!isProviderConfigStaleError(error)) throw error;
      defaultCloudProviderConfig.invalidateAI();
      const refreshed = effectiveAIProvider(await defaultCloudProviderConfig.readAIProviders({ force: true }));
      if (!refreshed || refreshed.id === providerID) throw error;
      planned = await sendPlan(refreshed.id);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pnlab:credits-updated'));
    }
    return reply(planned);
  },
};

export const nativeClips = createClipClient(bridge, requireCloudDevice);

export async function shareClipAudio(id: string) {
  requireCloudDevice();
  const raw = await cloudApi<Record<string, unknown>>(`/api/clips/${encodeURIComponent(id)}`);
  const clip = mapCloudClip(raw);
  const origin = activeCloudOrigin();
  const url = `${origin}/dashboard/clips/${encodeURIComponent(clip.id)}`;
  const completed = await cloudShareItem(`${clip.title} — ${clip.episode_title}\n${url}`, url);
  if (!completed) throw new DOMException('Share cancelled', 'AbortError');
}

export async function shareClipImage(png: Blob) {
  requireCloudDevice();
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    const file = new File([png], 'highlight.png', { type: 'image/png' });
    if (!navigator.canShare || navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] });
      return;
    }
  }
  throw new Error('当前环境暂不支持分享高亮图片。');
}

export async function shareClipMarkdown(markdown: string, fileName: string) {
  await shareDeviceTextFile(markdown, fileName);
}

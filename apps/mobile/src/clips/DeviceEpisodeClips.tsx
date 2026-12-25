import { useCallback, useEffect, useRef, useState } from 'react';
import { EpisodeClips } from '../../../../web/app/dashboard/episodes/[id]/episode-clips';
import type { EpisodeClip, NamedList } from '../../../../web/app/dashboard/episodes/[id]/episode-types';
import { timeLabel } from '../../../../packages/podcast-domain/src/time-label';
import { nativeSavedLists } from '../lists/native-saved-lists';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';
import { clipReviewItem } from '../player/use-native-clip-review';
import type { DeviceClip } from './clip-client';
import { createDeviceList } from './clip-lists';
import { nativeClips, shareClipMarkdown } from './native-clips';

type Episode = { id: number; title: string; podcastTitle: string; imageUrl?: string | null; publishedAt: string };

/** Episode workspace Clips tab: the shared Web panel over native Clips, Review and list membership. */
export function DeviceEpisodeClips({ episode, clips, onClipsChange, notify }: {
  episode: Episode; clips: DeviceClip[]; onClipsChange: (update: (clips: DeviceClip[]) => DeviceClip[]) => void;
  notify: (message: string) => void;
}) {
  const { clipReview } = useMobilePlayback();
  const [lists, setLists] = useState<NamedList[]>([]);
  const lifetime = useRef(new AbortController());
  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; return () => controller.abort(); }, [episode.id]);
  const excerpt = useCallback((clip: EpisodeClip) => clips.find(item => item.id === clip.id)?.excerpt || clip.title, [clips]);
  return <EpisodeClips clips={clips} episode={episode} lists={lists} excerptFor={excerpt} createList={createDeviceList}
    onOpenLists={async () => {
      const result = await nativeSavedLists.all(lifetime.current.signal);
      if (!lifetime.current.signal.aborted) setLists(result.map(list => ({ ...list, episode_count: list.episodeIDs.length })));
    }}
    onDelete={async (clip, signal) => {
      let snapshot: DeviceClip[] = [];
      onClipsChange(items => {
        snapshot = items;
        return items.filter(item => item.id !== clip.id);
      });
      try {
        await nativeClips.delete(clip.id, signal);
        if (signal?.aborted) return;
        notify(`“${clip.title}”已删除。`);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          onClipsChange(() => snapshot);
        }
        throw error;
      }
    }}
    onSetList={async (clip, list) => {
      const previousList = { list_id: clip.list_id ?? null, list_name: clip.list_name ?? null };
      onClipsChange(items => items.map(item => item.id === clip.id ? { ...item, list_id: list?.id ?? null, list_name: list?.name ?? null } : item));
      try {
        if (list) await nativeClips.move(clip.id, list.id); else await nativeClips.removeFromList(clip.id);
        notify(list ? `已加入“${list.name}”。` : '已从列表移除。');
      } catch (error) {
        onClipsChange(items => items.map(item => item.id === clip.id ? { ...item, ...previousList } : item));
        throw error;
      }
    }}
    onPlay={clip => { const record = clips.find(item => item.id === clip.id); if (record) clipReview.start([clipReviewItem(record)]); }}
    onReviewAll={() => clipReview.start(clips.map(clipReviewItem))}
    onExportAll={async format => {
      if (format !== 'markdown') { notify(`${format === 'readwise' ? 'Readwise' : 'Notion'} DEMO 尚未连接；没有发送任何数据。`); return; }
      if (!clips.length) return;
      const markdown = [`# ${episode.title} - Clips`, '', ...clips.flatMap(clip => [`## ${clip.title}`, '',
        `${timeLabel(clip.start_seconds)} - ${timeLabel(clip.end_seconds)}`, '', excerpt(clip), ''])].join('\n');
      try { await shareClipMarkdown(markdown, `${episode.title.replace(/[\\/:*?"<>|]/g, '-')}-clips.md`); notify('片段 Markdown 已导出。'); }
      catch (error) { notify(error instanceof Error ? error.message : '导出未完成，请重试。'); }
    }} />;
}

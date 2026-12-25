import { memo } from 'react';
import { EpisodeExportDialogSurface } from '../../../../web/app/dashboard/episodes/[id]/episode-export-dialog-surface';
import { deviceEpisodeExport } from '../library/native-library';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { ShellLink } from '../../../../web/components/ShellPlatform';
import type { EpisodeListItem } from '../../../../packages/podcast-domain/src/library-episode';
import { LibraryEpisodeControlSurface } from '../../../../web/app/dashboard/episodes/library-episode-control-surface';
import { EpisodeAddToListDialog } from '../../../../web/app/dashboard/episodes/[id]/episode-add-to-list-dialog';
import { PodcastEpisodeRowSurface } from '../../../../web/app/dashboard/podcasts/[id]/podcast-episode-row-surface';
import { useMobileEpisodeLivePlayback, useMobilePlayback } from '../player/MobilePlaybackProvider';
import type { CatalogEpisode } from '../library/catalog';
import { useLibraryEpisodeActions } from '../library/use-library-episode-actions';
import { useEpisodeListPicker } from '../lists/use-episode-list-picker';

const keepCatalog = () => {};

/** Podcast Detail row: the shared Web row and control dialog, driven by native playback/state/lists. */
export const MobilePodcastEpisode = memo(function MobilePodcastEpisode({ item, record }: { item: EpisodeListItem; record: CatalogEpisode }) {
  const { playback, queue } = useMobilePlayback();
  const livePlayback = useMobileEpisodeLivePlayback(record.id);
  const { text } = useLanguage();
  // Like the Web row, state changes update this row in place; the catalog page is not reloaded.
  const actions = useLibraryEpisodeActions(record, keepCatalog);
  const picker = useEpisodeListPicker(record.id, keepCatalog);
  const player = playback.state;
  const queued = player.episodeID === record.id || queue.state.episodeIDs.includes(record.id);
  const userState = actions.userState;
  const restoreFocus = () => window.requestAnimationFrame(() => actions.triggerRef.current?.focus({ preventScroll: true }));
  return <>
    <PodcastEpisodeRowSurface episode={item} read={Boolean(userState?.isRead)} queued={queued}
      livePlayback={livePlayback}
      menuOpen={actions.open} triggerRef={actions.triggerRef} onToggleMenu={actions.toggle} Link={ShellLink} />
    <LibraryEpisodeControlSurface Link={ShellLink} open={actions.open}
      episode={{ ...item, starred: Number(Boolean(userState?.starred)), completed: Number(Boolean(userState?.completed)), is_read: Number(Boolean(userState?.isRead)) }}
      starred={Boolean(userState?.starred)} completed={Boolean(userState?.completed)} read={Boolean(userState?.isRead)}
      queued={queued} busy={actions.busy} error={actions.error} text={text}
      onClose={actions.close} onAfterClose={() => { if (!picker.open) { actions.afterClose(); restoreFocus(); } }}
      onPlayNow={() => { void actions.play(); }} onQueueNext={() => { void actions.enqueue('next'); }}
      onQueueEnd={() => { void actions.enqueue('end'); }} onToggleStar={() => { void actions.update('starred'); }}
      onToggleComplete={() => { void actions.update('completed'); }} onMarkUnread={() => { void actions.update('isRead'); }}
      onAddToList={() => { void actions.run(picker.refresh); }} onShare={() => { void actions.share(); }}
      renderExport={(state, onClose) => <EpisodeExportDialogSurface port={deviceEpisodeExport} state={state} episodeId={record.id} episodeTitle={record.title}
        text={text} onClose={onClose} printInWorkspace={false} />} />
    <EpisodeAddToListDialog open={picker.open} episode={{ title: record.title, imageUrl: record.artworkUrl || record.podcastArtworkUrl }}
      lists={picker.lists} currentListName={picker.currentListName} busy={picker.busy} text={text}
      onClose={() => { picker.close(); restoreFocus(); }} onRefresh={picker.refresh} onAssign={picker.assign} onCreate={picker.create} />
  </>;
});

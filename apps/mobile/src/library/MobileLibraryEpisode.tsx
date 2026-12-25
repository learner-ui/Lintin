import { useState } from 'react';
import { EpisodeExportDialogSurface } from '../../../../web/app/dashboard/episodes/[id]/episode-export-dialog-surface';
import { deleteDeviceUpload, deviceEpisodeExport } from './native-library';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { LibraryDeleteDialog } from '../../../../web/components/LibraryDeleteDialog';
import { ShellLink } from '../../../../web/components/ShellPlatform';
import { LibraryEpisodeControlSurface } from '../../../../web/app/dashboard/episodes/library-episode-control-surface';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';
import type { CatalogEpisode } from './catalog';
import { MobileLibraryEpisodeRow } from './MobileLibraryEpisodeRow';
import { sharedLibraryEpisode } from './shared-library-episode';
import { useLibraryEpisodeActions } from './use-library-episode-actions';
import { useEpisodeListPicker } from '../lists/use-episode-list-picker';
import { EpisodeAddToListDialog } from '../../../../web/app/dashboard/episodes/[id]/episode-add-to-list-dialog';

/** Web `LibraryEpisodeRow` on the device; `view` is the library partition (Web default "updates", e.g. inside a list). */
export function MobileLibraryEpisode({ episode, view = 'updates', onChanged, onRemoveFromList }: { episode: CatalogEpisode; view?: string; onChanged: () => void; onRemoveFromList?: () => Promise<void> }) {
  const { playback, queue } = useMobilePlayback();
  const { text } = useLanguage();
  const actions = useLibraryEpisodeActions(episode, onChanged);
  const picker = useEpisodeListPicker(episode.id, onChanged);
  const [deleteUploadOpen, setDeleteUploadOpen] = useState(false);
  const deletableUpload = !onRemoveFromList && episode.audioOrigin === 'imported';
  const current = { ...episode, userState: actions.userState };
  return <>
    <MobileLibraryEpisodeRow episode={current} player={playback.state} queue={queue.state}
      menuOpen={actions.open} triggerRef={actions.triggerRef} onToggleMenu={actions.toggle} />
    <LibraryEpisodeControlSurface Link={ShellLink} episode={sharedLibraryEpisode(current)} open={actions.open}
      starred={Boolean(actions.userState?.starred)} completed={Boolean(actions.userState?.completed)} read={Boolean(actions.userState?.isRead)}
      queued={queue.state.episodeIDs.includes(episode.id)} busy={actions.busy} error={actions.error} text={text}
      onClose={actions.close} onAfterClose={() => { if (!picker.open && !deleteUploadOpen) actions.afterClose(); }}
      onPlayNow={() => { void actions.play(); }} onQueueNext={() => { void actions.enqueue('next'); }}
      onQueueEnd={() => { void actions.enqueue('end'); }} onToggleStar={() => { void actions.update('starred'); }}
      onToggleComplete={() => { void actions.update('completed'); }} onMarkUnread={() => { void actions.update('isRead'); }}
      variant={onRemoveFromList ? 'list' : 'library'} showRemove={view !== 'inbox'}
      removeLabel={onRemoveFromList ? text('移出列表', 'Remove from List') : deletableUpload ? text('删除上传', 'Delete Upload') : undefined}
      onRemove={() => {
        if (onRemoveFromList) void actions.run(onRemoveFromList);
        else if (deletableUpload) { actions.close(); setDeleteUploadOpen(true); }
        else void actions.update('inLibrary');
      }}
      onAddToList={() => { void actions.run(picker.refresh); }} onShare={() => { void actions.share(); }}
      renderExport={(state, onClose) => <EpisodeExportDialogSurface port={deviceEpisodeExport} state={state} episodeId={episode.id} episodeTitle={episode.title}
        text={text} onClose={onClose} printInWorkspace={false} />} />
    {deleteUploadOpen ? <LibraryDeleteDialog
      title={text('删除这个上传？', 'Delete this upload?')}
      description={text('音频、逐字稿和 AI 结果会从服务器删除，并释放你的上传空间。此操作无法撤销。', 'The audio, transcript, and AI results are deleted from the server and your upload space is freed. This cannot be undone.')}
      onClose={() => setDeleteUploadOpen(false)}
      onDelete={async signal => {
        await deleteDeviceUpload(episode.id, signal);
        setDeleteUploadOpen(false);
        onChanged();
      }}
    /> : null}
    <EpisodeAddToListDialog open={picker.open} episode={{ title: episode.title, imageUrl: episode.artworkUrl || episode.podcastArtworkUrl }}
      lists={picker.lists} currentListName={picker.currentListName} busy={picker.busy} text={text}
      onClose={() => { picker.close(); window.requestAnimationFrame(() => actions.triggerRef.current?.focus()); }} onRefresh={picker.refresh} onAssign={picker.assign} onCreate={picker.create} />
  </>;
}

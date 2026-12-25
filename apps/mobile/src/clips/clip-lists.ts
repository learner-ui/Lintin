import type { NamedList } from '../../../../web/app/dashboard/episodes/[id]/episode-types';
import type { ListDraft } from '../../../../web/app/dashboard/lists/list-editor';
import { nativeSavedLists } from '../lists/native-saved-lists';

/** Native list creation for shared dialogs that accept an injected creator. */
export async function createDeviceList(draft: ListDraft, signal: AbortSignal): Promise<NamedList> {
  const list = await nativeSavedLists.create(draft, signal);
  return { ...list, episode_count: list.episodeIDs.length };
}

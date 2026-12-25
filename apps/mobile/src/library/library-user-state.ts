export type LibraryUserState = {
  episodeID: number; starred: boolean; completed: boolean; isRead: boolean;
  inLibrary: boolean; inInbox: boolean; revision: number;
};
export type LibraryStateField = 'starred' | 'completed' | 'isRead' | 'inLibrary';
export type LibraryPartition = 'all' | 'inbox' | 'updates' | 'starred' | 'completed' | 'read' | 'process' | 'history' | 'imports' | 'uploads';

export function readLibraryUserState(value: unknown, episodeID: number): LibraryUserState {
  const state = value as Record<string, unknown> | null;
  if (!state || typeof state !== 'object' || state.episodeID !== episodeID
    || !Number.isSafeInteger(episodeID) || episodeID <= 0
    || !Number.isSafeInteger(state.revision) || Number(state.revision) < 0
    || !['starred', 'completed', 'isRead', 'inLibrary', 'inInbox'].every(key => typeof state[key] === 'boolean')
    || (state.inInbox && (state.completed || !state.inLibrary))) throw new Error('无效的节目状态。');
  return { episodeID, revision: Number(state.revision), starred: state.starred as boolean,
    completed: state.completed as boolean, isRead: state.isRead as boolean,
    inLibrary: state.inLibrary as boolean, inInbox: state.inInbox as boolean };
}

type StateCommand = { episodeID: number; field: LibraryStateField; value: boolean; expectedRevision: number; confirmed: true };
type StatePort = { setEpisodeState(options: StateCommand): Promise<unknown>; dismissInbox(options: { confirmed: true }): Promise<unknown> };

/** No automatic retries: an uncertain write is resolved by re-reading its revision. */
export function createLibraryStateClient(port: StatePort, requireDevice: () => void) {
  const pending = new Set<number | 'inbox'>();
  async function exclusive<T>(key: number | 'inbox', action: () => Promise<T>) {
    requireDevice();
    if (pending.has(key)) throw new Error('操作进行中。');
    pending.add(key);
    try { return await action(); } finally { pending.delete(key); }
  }
  return {
    set: (state: LibraryUserState, field: LibraryStateField, value: boolean) => exclusive(state.episodeID, async () => {
      readLibraryUserState(state, state.episodeID);
      if (!['starred', 'completed', 'isRead', 'inLibrary'].includes(field) || typeof value !== 'boolean') throw new Error('无效的节目操作。');
      const response = await port.setEpisodeState({ episodeID: state.episodeID, field, value, expectedRevision: state.revision, confirmed: true }) as { state?: unknown };
      const result = readLibraryUserState(response?.state, state.episodeID);
      const minimumRevision = state.revision + (state[field] === value ? 0 : 1);
      if (result.revision < minimumRevision || result[field] !== value) throw new Error('节目状态未确认，请刷新后重试。');
      return result;
    }),
    dismiss: () => exclusive('inbox', async () => {
      const response = await port.dismissInbox({ confirmed: true }) as { dismissed?: unknown };
      if (!Number.isSafeInteger(response?.dismissed) || Number(response.dismissed) < 0) throw new Error('无效的收件箱结果。');
      return Number(response.dismissed);
    }),
  };
}

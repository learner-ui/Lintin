export type ImportedAudioState = { schemaVersion: 1; episodeID: number; status: 'available' | 'missing' | 'removalPending' | 'removed'; bytes: number | null };
type Bridge = {
  importedAudioState(options: { episodeID: number }): Promise<unknown>;
  removeImportedAudio(options: { episodeID: number; confirmedUniqueSourceRemoval: true }): Promise<unknown>;
};
export function readImportedAudioState(value: unknown, episodeID: number): ImportedAudioState {
  const row = value as Partial<ImportedAudioState> | null;
  if (!row || row.schemaVersion !== 1 || row.episodeID !== episodeID
    || !['available', 'missing', 'removalPending', 'removed'].includes(String(row.status))
    || (row.status === 'available' ? !Number.isSafeInteger(row.bytes) || Number(row.bytes) <= 0 : row.bytes != null)) {
    throw new Error('无效的导入音频状态，请重新读取。');
  }
  return { schemaVersion: 1, episodeID, status: row.status!, bytes: row.bytes ?? null };
}
export function createImportedAudioClient(bridge: Bridge, requireDevice: () => void) {
  const pending = new Set<number>();
  const validate = (id: number) => { requireDevice(); if (!Number.isSafeInteger(id) || id <= 0) throw new Error('无效的单集编号。'); };
  return {
    async read(id: number, signal: AbortSignal) {
      signal.throwIfAborted(); validate(id);
      const value = await bridge.importedAudioState({ episodeID: id });
      signal.throwIfAborted(); return readImportedAudioState(value, id);
    },
    async remove(id: number, confirmed: boolean, signal: AbortSignal) {
      signal.throwIfAborted(); validate(id);
      if (!confirmed) throw new Error('请确认删除唯一的本地音频来源。');
      if (pending.has(id)) throw new Error('音频删除正在进行。');
      pending.add(id);
      try {
        const value = await bridge.removeImportedAudio({ episodeID: id, confirmedUniqueSourceRemoval: true }) as { schemaVersion?: number; episodeID?: number; removed?: boolean } | null;
        signal.throwIfAborted();
        if (!value || value.schemaVersion !== 1 || value.episodeID !== id || value.removed !== true) throw new Error('未确认音频删除结果，请重新读取。');
      } finally { pending.delete(id); }
    },
  };
}

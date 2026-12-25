export type ImportResult = { cancelled: true } | { cancelled: false; episodeID: number };
export function readImportResult(value: unknown): ImportResult {
  if (!value || typeof value !== 'object') throw new Error('设备返回的导入结果无效。');
  const row = value as Record<string, unknown>;
  if (row.cancelled === true && row.episodeID == null) return { cancelled: true };
  if (row.cancelled === false && Number.isSafeInteger(row.episodeID) && Number(row.episodeID) > 0) {
    return { cancelled: false, episodeID: Number(row.episodeID) };
  }
  throw new Error('设备返回的导入结果无效。');
}

export function createAudioImporter(bridge: { pickAudio(options: { confirmed: true }): Promise<unknown> }, requireDevice: () => void) {
  let pending = false;
  return async (): Promise<ImportResult> => {
    requireDevice();
    if (pending) throw new Error('正在导入音频，请稍候。');
    pending = true;
    try { return readImportResult(await bridge.pickAudio({ confirmed: true })); }
    finally { pending = false; }
  };
}

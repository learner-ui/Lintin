import { readImportResult } from './audio-import-client.ts';

export type UploadMetadata = { title: string; description: string; keywords: string; speakers: string };
export type UploadDraft = { token: string; name: string; bytes: number };
export type UploadState = UploadMetadata & { draft: UploadDraft | null; phase: 'idle' | 'choosing' | 'saving' | 'removing' | 'complete'; error: string; episodeID: number | null; submitted: boolean };
export const emptyUpload: UploadState = { title: '', description: '', keywords: '', speakers: '', draft: null, phase: 'idle', error: '', episodeID: null, submitted: false };
export type UploadBridge = {
  prepareAudio(options: { confirmed: true }): Promise<unknown>;
  commitAudio(options: UploadMetadata & { confirmed: true; token: string }): Promise<unknown>;
  discardAudio(options: { token: string; cancelPendingSave?: true }): Promise<unknown>;
};

export function readUploadDraft(value: unknown): UploadDraft | null {
  if (!value || typeof value !== 'object') throw new Error('文件选择结果无效。');
  const row = value as Record<string, unknown>;
  if (row.cancelled === true && row.token == null) return null;
  if (row.cancelled !== false || typeof row.token !== 'string' || !/^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/.test(row.token)
    || typeof row.name !== 'string' || !row.name || /[/\\\0]/.test(row.name)
    || !Number.isSafeInteger(row.bytes) || Number(row.bytes) <= 0 || Number(row.bytes) > 500 * 1024 * 1024) {
    throw new Error('文件选择结果无效。');
  }
  return { token: row.token, name: row.name, bytes: Number(row.bytes) };
}

/** One form lifetime. Native owns files/publication; UI owns editable metadata and explicit commands. */
export function createUploadSession(bridge: UploadBridge, requireDevice: () => void, changed: (state: UploadState) => void,
  cleanupFailed: () => void) {
  let state = { ...emptyUpload };
  let active = true;
  let pending: Promise<void> | null = null;
  const update = (patch: Partial<UploadState>) => { state = { ...state, ...patch }; if (active) changed(state); };
  async function cleanup() {
    if (!state.draft) return;
    try { await bridge.discardAudio({ token: state.draft.token }); }
    catch { cleanupFailed(); } // Native restart cleanup remains the fallback; never log paths or raw errors.
  }
  function run(phase: 'choosing' | 'saving' | 'removing', operation: () => Promise<void>) {
    if (!active || pending) return Promise.resolve();
    const previous = state.phase;
    update({ phase, error: '' });
    pending = Promise.resolve().then(async () => {
      try { requireDevice(); await operation(); }
      catch (failure) { update({ error: failure instanceof Error ? failure.message : '音频操作失败，请重试。', phase: previous }); }
      finally {
        if (state.phase === phase) update({ phase: 'idle' });
        pending = null;
        if (!active) await cleanup();
      }
    });
    return pending;
  }
  return {
    change(field: keyof UploadMetadata, value: string) { if (active && !pending && !state.submitted) update({ [field]: value }); },
    report(error: string) { if (active && !pending) update({ error }); },
    choose() { return run('choosing', async () => {
      const draft = readUploadDraft(await bridge.prepareAudio({ confirmed: true }));
      if (draft) update({ draft, title: state.title || draft.name.replace(/\.[^.]+$/, ''), episodeID: null, phase: 'idle', submitted: false });
      else update({ phase: state.episodeID ? 'complete' : 'idle' });
    }); },
    save() {
      if (!state.draft || !state.title.trim() || state.episodeID) return Promise.resolve();
      const token = state.draft.token;
      const metadata = Object.fromEntries(['title', 'description', 'keywords', 'speakers'].map(key => [key, state[key as keyof UploadMetadata].trim()])) as UploadMetadata;
      return run('saving', async () => {
        const limits: Record<keyof UploadMetadata, number> = { title: 200, description: 5000, keywords: 1000, speakers: 1000 };
        if (Object.entries(limits).some(([key, limit]) => metadata[key as keyof UploadMetadata].length > limit || metadata[key as keyof UploadMetadata].includes('\0'))) {
          throw new Error('请缩短超出限制的字段并移除无效字符后保存。');
        }
        // A lost bridge reply can mean Native already committed. Retrying must retain the same input.
        update({ submitted: true });
        const result = readImportResult(await bridge.commitAudio({ token, confirmed: true, ...metadata }));
        if (result.cancelled) throw new Error('设备未确认音频已保存，请重试。');
        update({ episodeID: result.episodeID, phase: 'complete' });
      });
    },
    remove() { return run('removing', async () => {
      if (state.draft) await bridge.discardAudio({ token: state.draft.token, cancelPendingSave: true });
      update({ draft: null, episodeID: null, phase: 'idle', submitted: false });
    }); },
    dispose() { active = false; if (!pending) return cleanup(); return pending; },
  };
}

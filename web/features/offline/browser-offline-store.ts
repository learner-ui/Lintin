import { prepareOfflineCopy, readOfflineEpisode, type OfflineEpisode, type OfflinePort } from "./offline-contract";

type Stored = OfflineEpisode & { audioBlob?: Blob };
const pending = new Set<number>();
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("lintin-offline-episodes", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("episodes", { keyPath: "episode.id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("无法打开设备存储，请检查浏览器存储权限。"));
    request.onblocked = () => reject(new Error("离线存储被其他页面占用，请关闭旧页面后重试。"));
  });
}
async function read(id: number | null, signal: AbortSignal): Promise<Stored[]> {
  signal.throwIfAborted();
  const db = await database();
  try {
    signal.throwIfAborted();
    const values = await new Promise<Stored[]>((resolve, reject) => {
      const transaction = db.transaction("episodes", "readonly");
      const store = transaction.objectStore("episodes");
      const request = id === null ? store.getAll() : store.get(id);
      request.onsuccess = () => resolve(id === null ? request.result : request.result ? [request.result] : []);
      request.onerror = () => reject(request.error);
    });
    signal.throwIfAborted();
    return values.map(value => ({ ...readOfflineEpisode(value), audio: value.audio && Boolean(value.audioBlob?.size), audioBlob: value.audioBlob }));
  } finally { db.close(); }
}
async function write(id: number, value: Stored | null, expectedRevision: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const db = await database();
  try {
    signal.throwIfAborted(); // Opening IndexedDB is asynchronous; cancellation may already have happened.
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("episodes", "readwrite");
      const store = transaction.objectStore("episodes");
      const abort = () => { try { transaction.abort(); } catch { /* Already committed. */ } };
      signal.addEventListener("abort", abort, { once: true });
      let conflict = false;
      store.get(id).onsuccess = event => {
        const old = (event.target as IDBRequest<Stored | undefined>).result;
        if ((old?.revision ?? 0) !== expectedRevision) { conflict = true; transaction.abort(); return; }
        if (value) store.put({ ...value, revision: expectedRevision + 1 }); else store.delete(id);
      };
      transaction.oncomplete = () => { signal.removeEventListener("abort", abort); resolve(); };
      transaction.onabort = transaction.onerror = () => { signal.removeEventListener("abort", abort); reject(new Error(conflict ? "下载内容已在其他页面变化，请刷新后重试。" : "保存失败，可能是设备空间不足。已保存的内容仍保留。")); };
    });
  } finally { db.close(); }
}
async function exclusive<T>(id: number, operation: () => Promise<T>) {
  if (pending.has(id)) throw new Error("该节目正在下载或删除，请稍后重试。");
  pending.add(id);
  try { return await operation(); } finally { pending.delete(id); }
}
async function validateAudio(blob: Blob, signal: AbortSignal) {
  const url = URL.createObjectURL(blob), audio = new Audio();
  try {
    await new Promise<void>((resolve, reject) => {
      const stop = () => finish(false);
      const timer = window.setTimeout(stop, 15000);
      const finish = (valid: boolean) => { clearTimeout(timer); signal.removeEventListener("abort", stop); audio.onloadedmetadata = null; audio.onerror = null; if (valid) resolve(); else reject(new Error("音频无法解码或下载已停止。")); };
      signal.addEventListener("abort", stop, { once: true });
      audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) && audio.duration > 0);
      audio.onerror = () => finish(false);
      if (signal.aborted) { stop(); return; }
      audio.preload = "metadata"; audio.src = url;
    });
  } finally { audio.removeAttribute("src"); audio.load(); URL.revokeObjectURL(url); }
}

export const browserOffline: OfflinePort = {
  list: async signal => (await read(null, signal)).filter(value => value.text || value.audio).map(value => ({ episode: value.episode, audio: value.audio, hasText: Boolean(value.text), savedAt: value.savedAt })).sort((a, b) => b.savedAt - a.savedAt),
  read: async (id, signal) => (await read(id, signal))[0] ?? null,
  save: (draft, selection, progress, signal) => exclusive(draft.episode.id, async () => {
    const id = draft.episode.id;
    const previous = (await read(id, signal))[0] ?? null;
    const next: Stored = { ...prepareOfflineCopy(draft, selection, previous), audioBlob: previous?.audioBlob };
    progress({ stage: "text" });
    await write(id, next, next.revision, signal); next.revision += 1;
    if (selection.audio && !next.audio) {
      progress({ stage: "audio" });
      // relay=1: same-origin bytes even when the server keeps no audio (hosted, ADR 0001).
      const response = await fetch(`/api/episodes/${id}/audio?relay=1`, { signal, cache: "no-store" });
      if (!response.ok || !response.body) throw new Error("音频下载失败，请重试。已保存的文本仍保留。");
      const mime = response.headers.get("content-type")?.split(";")[0] ?? "";
      if (!/^(audio\/|application\/octet-stream)/.test(mime)) throw new Error("服务器没有返回音频文件。");
      const total = Number(response.headers.get("content-length")) || undefined;
      const reader = response.body.getReader(), parts: ArrayBuffer[] = [];
      let received = 0;
      try {
        while (true) {
          const result = await reader.read(); signal.throwIfAborted();
          if (result.done) break;
          received += result.value.byteLength;
          if (received > 1024 * 1024 * 1024) throw new Error("音频超过本浏览器 1 GB 下载上限。");
          parts.push(result.value.slice().buffer); progress({ stage: "audio", received, total });
        }
      } finally { await reader.cancel().catch(() => undefined); }
      if (!received || (total && received !== total)) throw new Error("音频下载不完整，请重试。");
      const blob = new Blob(parts, { type: mime });
      await validateAudio(blob, signal); signal.throwIfAborted();
      progress({ stage: "saving" });
      await write(id, { ...next, audio: true, audioBlob: blob }, next.revision, signal);
    }
  }),
  remove: (id, signal) => exclusive(id, async () => {
    const current = (await read(id, signal))[0];
    if (current) {
      await write(id, null, current.revision, signal);
      window.dispatchEvent(new CustomEvent("lintin:offline-audio-removed", { detail: id }));
    }
  }),
};

export async function browserOfflineAudio(id: number, signal: AbortSignal) {
  const current = (await read(id, signal))[0];
  if (!current?.audio || !current.audioBlob) throw new Error("本集未保存音频，请先下载。");
  return URL.createObjectURL(current.audioBlob);
}

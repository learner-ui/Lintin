import type { PlayerApiRequest } from "./player-types";

export type PlaybackState = {
  episode_id: number;
  play_position_seconds: number;
  playback_revision: number;
  playback_write_id: string | null;
  playback_finished: number;
  queued?: number;
  account_scope?: string;
  can_read_content?: boolean;
};
type Checkpoint = { episodeId: number; position: number; revision: number; writeId: string; predecessor?: string };
type Journal = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const PLAYBACK_FLUSH_EVENT = "lintin:flush-playback";

/** Small account-scoped journal; never stores audio, credentials, or episode text. */
export class PlaybackSync {
  private states = new Map<number, PlaybackState>();
  private pending = new Map<number, Checkpoint>();
  private sending = new Map<number, string>();
  private chain: Promise<unknown> = Promise.resolve();
  private key: string;
  private request: PlayerApiRequest;
  private storage?: Journal;
  private notice: (message: string) => void;
  private scope: string;
  private prepared = new Set<number>();
  private provisional = new Set<number>();

  constructor(request: PlayerApiRequest, scope: string, storage?: Journal,
              notice: (message: string) => void = () => {}) {
    this.request = request; this.storage = storage; this.notice = notice;
    this.scope = scope;
    this.key = `lintin:playback-checkpoints:${scope}`;
    try {
      const entries: Checkpoint[] = JSON.parse(storage?.getItem(this.key) || "[]");
      for (const p of entries.slice(-8)) {
        if (Number.isSafeInteger(p.episodeId) && Number.isFinite(p.position) && p.position >= 0
          && Number.isInteger(p.revision) && typeof p.writeId === "string") this.pending.set(p.episodeId, p);
      }
    } catch { /* Invalid browser journal cannot authorize a server write. */ }
  }

  private save() {
    try {
      if (this.pending.size) this.storage?.setItem(this.key, JSON.stringify([...this.pending.values()].slice(-8)));
      else this.storage?.removeItem(this.key);
    } catch { this.notice("浏览器无法保存离线进度，请保持网络连接。"); }
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.chain.then(operation);
    this.chain = result.catch(() => undefined);
    return result;
  }

  accept(state: PlaybackState) { this.states.set(state.episode_id, state); }
  consumePreparedStart(episodeId: number): boolean {
    const prepared = this.prepared.has(episodeId);
    this.prepared.delete(episodeId);
    return prepared;
  }

  checkpoint(episodeId: number, position: number) {
    if (this.provisional.has(episodeId)) return;
    const state = this.states.get(episodeId);
    if (!state || !Number.isFinite(position) || position < 0) return;
    if (!this.pending.has(episodeId) && Math.abs(state.play_position_seconds - position) < 0.05) return;
    this.pending.set(episodeId, { episodeId, position, revision: state.playback_revision,
      writeId: crypto.randomUUID(), predecessor: this.sending.get(episodeId) ?? this.pending.get(episodeId)?.predecessor });
    this.save();
  }

  private async deliver(episodeId: number): Promise<void> {
    let pending = this.pending.get(episodeId);
    if (!pending) return;
    // Read before replay: a lost response may already have committed, or another
    // device may have taken ownership. Never replay stale local progress blindly.
    const latest = await this.request<PlaybackState>(`/api/episodes/${episodeId}/state`, { keepalive: true });
    if (latest.playback_write_id === pending.writeId) {
      this.pending.delete(episodeId); this.accept(latest); this.save(); return;
    }
    if (latest.playback_revision !== pending.revision) {
      if (pending.predecessor && latest.playback_write_id === pending.predecessor) {
        pending = { ...pending, revision: latest.playback_revision };
        this.pending.set(episodeId, pending);
      } else {
        this.pending.delete(episodeId); this.states.delete(episodeId); this.save();
        this.notice("播放进度已由其他窗口更新；再次播放将使用账号的最新进度。");
        return;
      }
    }
    this.sending.set(episodeId, pending.writeId);
    try {
      const saved = await this.request<PlaybackState>(`/api/episodes/${episodeId}/state`, {
        method: "PUT", keepalive: true,
        body: JSON.stringify({ play_position_seconds: pending.position,
          expected_account_scope: this.scope,
          expected_playback_revision: pending.revision, playback_write_id: pending.writeId }),
      });
      this.accept(saved);
      const newer = this.pending.get(episodeId);
      if (newer?.writeId === pending.writeId) this.pending.delete(episodeId);
      else if (newer) this.pending.set(episodeId, { ...newer, revision: saved.playback_revision, predecessor: undefined });
      this.save();
      this.notice("");
    } finally { this.sending.delete(episodeId); }
  }

  flush(): Promise<void> {
    return this.serial(async () => {
      for (const id of this.pending.keys()) await this.deliver(id);
    }).catch(error => {
      this.notice("播放进度暂未同步，已保存在此浏览器，将自动重试。");
      throw error;
    });
  }

  async restore(episodeId: number): Promise<PlaybackState> {
    await this.flush();
    // Restoring a paused card is a read, not a claim on another device's playback.
    return this.request<PlaybackState>(`/api/episodes/${episodeId}/state`);
  }

  async previewNext(episodeId: number, signal: AbortSignal): Promise<PlaybackState> {
    const state = await this.request<PlaybackState>(`/api/episodes/${episodeId}/state`, { signal });
    if (state.episode_id !== episodeId || state.account_scope !== this.scope) throw new Error("播放账号已改变，请刷新页面。");
    if (state.queued !== 1) throw new Error("下一集已不在播放队列。");
    // Preparation is a read, never a claim or a checkpoint owner.
    return state;
  }

  beginProvisional(episodeId: number) {
    this.provisional.add(episodeId);
    this.prepared.add(episodeId);
  }

  isProvisional(episodeId: number): boolean { return this.provisional.has(episodeId); }

  endProvisional(episodeId: number) {
    this.provisional.delete(episodeId);
    this.prepared.delete(episodeId);
  }

  async start(episodeId: number, startSeconds?: number): Promise<PlaybackState> {
    await this.flush();
    return this.serial(async () => {
      const state = await this.request<PlaybackState>(`/api/episodes/${episodeId}/playback/start`, {
        method: "POST", body: JSON.stringify({ request_id: crypto.randomUUID(), start_seconds: startSeconds,
          expected_account_scope: this.scope }),
      });
      this.accept(state);
      this.prepared.add(episodeId);
      return state;
    });
  }

  async advance(episodeId: number, position: number, requestId: string): Promise<PlaybackState | null> {
    await this.flush();
    return this.serial(async () => {
      const state = this.states.get(episodeId);
      if (!state) throw new Error("播放状态已改变，请重新选择要播放的节目。");
      const result = await this.request<{ next_state: PlaybackState | null }>(`/api/episodes/${episodeId}/playback/advance`, {
        method: "POST", body: JSON.stringify({ request_id: requestId,
          expected_account_scope: this.scope,
          expected_playback_revision: state.playback_revision, position_seconds: position }),
      });
      this.states.delete(episodeId);
      if (result.next_state) {
        this.accept(result.next_state);
        this.prepared.add(result.next_state.episode_id);
      }
      return result.next_state;
    });
  }
}

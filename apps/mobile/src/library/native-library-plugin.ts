import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { LibraryPartition, LibraryStateField } from './library-user-state';
import type { FeedImportIntent } from '../imports/feed-import';

export const library = registerPlugin<{
  capabilities(): Promise<unknown>;
  listEpisodes(options?: { state: LibraryPartition }): Promise<unknown>;
  shareEpisode(options: { episodeID: number }): Promise<{ completed?: boolean }>;
  exportEpisode(options: { episodeID: number; kind: 'markdown' | 'srt' }): Promise<{ completed?: boolean }>;
  printEpisode(): Promise<{ completed?: boolean }>;
  shareTextFile(options: { text: string; fileName: string }): Promise<{ completed?: boolean }>;
  getEpisode(options: { episodeID: number }): Promise<unknown>;
  getPodcast(options: { id: number }): Promise<unknown>;
  listPodcasts(): Promise<unknown>;
  podcastEpisodes(options: { id: number; offset: number; limit: number; oldestFirst: boolean }): Promise<unknown>;
  catalogHistory(options: { id: number }): Promise<unknown>;
  loadCatalogHistory(options: { id: number; requestKey: string }): Promise<unknown>;
  setEpisodeState(options: { episodeID: number; field: LibraryStateField; value: boolean; expectedRevision: number; confirmed: true }): Promise<unknown>;
  dismissInbox(options: { confirmed: true }): Promise<unknown>;
  listSubscriptions(): Promise<unknown>;
  addFeed(options: { url: string; confirmed: true }): Promise<unknown>;
  importFeed(options: FeedImportIntent & { confirmed: true }): Promise<unknown>;
  refreshFeed(options: { podcastID: number; confirmed: true }): Promise<unknown>;
  playerState(options?: { libraryScope: string }): Promise<unknown>;
  playEpisode(options: { episodeID: number; startAt?: number; localOnly?: boolean }): Promise<unknown>;
  playerCommand(options: { action: 'pause' | 'resume' | 'seek' | 'rate' | 'volume' | 'next' | 'previous'; value?: number }): Promise<unknown>;
  clipReview(options: ClipReviewCommand): Promise<unknown>;
  queueState(options?: { libraryScope: string }): Promise<unknown>;
  queueMetadata(options?: { libraryScope: string }): Promise<unknown>;
  reorderQueue(options: { episodeIDs: number[]; expectedRevision: number }): Promise<unknown>;
  clearQueue(options: { expectedRevision: number }): Promise<unknown>;
  saveQueueAsList(options: { name: string; expectedRevision: number }): Promise<unknown>;
  episodeLists(): Promise<unknown>;
  queueCommand(options: { action: 'next' | 'end' | 'remove'; episodeID: number; expectedRevision?: number }): Promise<unknown>;
  importedAudioState(options: { episodeID: number }): Promise<unknown>;
  removeImportedAudio(options: { episodeID: number; confirmedUniqueSourceRemoval: true }): Promise<unknown>;
  addListener(event: 'playerStateChanged' | 'queueChanged' | 'libraryChanged', callback: (state: unknown) => void): Promise<PluginListenerHandle>;
  refreshSubscriptions(): Promise<{ checked?: unknown; changed?: unknown; failed?: unknown }>;
  previewFeed(options: { url: string }): Promise<unknown>;
  externalMedia(options: { episodeID: number; action: 'progress' | 'playing' | 'ended'; position?: number; duration?: number; playing?: boolean }): Promise<unknown>;
}>('LintinLibrary');

export type ClipReviewCommand = { action: 'start'; clipIDs: string[]; index: number } | { action: 'move'; index: number }
  | { action: 'autoplay'; value: boolean } | { action: 'play' | 'pause' | 'end' } | { action: 'seek'; value: number };

export function requireDevice() {
  if (Capacitor.getPlatform() !== 'ios') throw new Error('请在 iOS App 中打开本机资料库。');
}

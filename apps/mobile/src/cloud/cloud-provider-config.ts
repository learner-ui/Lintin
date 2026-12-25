import { Capacitor } from '@capacitor/core';
import { activeCloudCacheScope, activeCloudOrigin, cloudApi } from './cloud-client.ts';
import {
  createCloudSwrStore,
  createPersistentCacheDriver,
  defaultPersistentCache,
  isValidCloudCacheScope,
  registerCloudScopeClearHandler,
} from './cloud-persistent-cache.ts';

export const PROVIDER_CONFIG_TTL_MS = 300_000;

export type CloudASRProfile = {
  id: number;
  provider_type?: string;
  display_name?: string;
  enabled?: boolean;
  adapter_status?: string;
  selected_model?: string | null;
  active_for_tasks?: string[];
  ready_credential_count?: number;
  [key: string]: unknown;
};

export type CloudAIProvider = {
  id: number;
  provider_name?: string;
  name?: string;
  enabled?: boolean;
  is_active?: boolean;
  has_api_key?: boolean;
  model?: string | null;
  [key: string]: unknown;
};

export type CloudKnowledgeModelItem = {
  capabilityID: string;
  providerID: string;
  model: string;
  providerName: string;
  destination: string;
};

export function effectiveASRProfile(profiles: ReadonlyArray<CloudASRProfile>): CloudASRProfile | null {
  return profiles.find(profile => (
    profile
    && Number.isSafeInteger(profile.id)
    && profile.id > 0
    && Array.isArray(profile.active_for_tasks)
    && profile.active_for_tasks.includes('episode_processing')
    && Boolean(profile.enabled)
    && profile.adapter_status === 'available'
    && Boolean(profile.selected_model && profile.selected_model.trim())
    && (profile.provider_type === 'local' || Number(profile.ready_credential_count ?? 0) > 0)
  )) ?? null;
}

export function effectiveAIProvider(providers: ReadonlyArray<CloudAIProvider>): CloudAIProvider | null {
  return providers.find(provider => (
    provider
    && Number.isSafeInteger(provider.id)
    && provider.id > 0
    && Boolean(provider.is_active)
    && Boolean(provider.enabled)
    && Boolean(provider.has_api_key)
    && Boolean(provider.model && provider.model.trim())
  )) ?? providers.find(provider => (
    provider
    && Number.isSafeInteger(provider.id)
    && provider.id > 0
    && Boolean(provider.enabled)
    && Boolean(provider.has_api_key)
    && Boolean(provider.model && provider.model.trim())
  )) ?? null;
}

export function mapUsableKnowledgeModels(
  providers: ReadonlyArray<CloudAIProvider>,
  destination: string,
): CloudKnowledgeModelItem[] {
  return providers
    .filter(item => (
      item
      && Number.isSafeInteger(item.id)
      && item.id > 0
      && Boolean(item.enabled)
      && Boolean(item.has_api_key)
      && typeof item.model === 'string'
      && Boolean(item.model.trim())
    ))
    .slice()
    .sort((a, b) => Number(Boolean(b.is_active)) - Number(Boolean(a.is_active)))
    .map(item => ({
      capabilityID: String(item.id),
      providerID: String(item.id),
      model: String(item.model).trim(),
      providerName: String(item.provider_name || item.name || 'Cloud AI').trim(),
      destination,
    }));
}

const PRE_EXECUTION_CONFIG_MARKERS = [
  'ai provider must match',
  'ai provider is disabled',
  'ai provider profile not found',
  'ai provider api key is not configured',
  'choose an ai provider model',
  'asr profile is not assigned',
  'asr provider profile is disabled',
  'asr provider profile not found',
  'asr provider adapter is unavailable',
];

/**
 * Matches only deterministic pre-submission provider/profile mismatches rejected before any paid
 * upstream request or credit charge runs. Never matches quota, rate-limit, or unlock conflicts.
 */
export function isProviderConfigStaleError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const message = typeof (error as { message?: unknown }).message === 'string'
    ? (error as { message: string }).message.toLowerCase()
    : '';
  if (!message) return false;
  return PRE_EXECUTION_CONFIG_MARKERS.some(marker => message.includes(marker));
}

function sanitizeProvidersForStorage<T extends { id?: unknown }>(rows: ReadonlyArray<T>): T[] {
  return rows
    .filter(item => item && typeof item === 'object' && Number.isSafeInteger(Number(item.id)) && Number(item.id) > 0)
    .map(item => {
      const copy = { ...(item as Record<string, unknown>) };
      delete copy.base_url;
      delete copy.credentials;
      delete copy.last_probe_message;
      delete copy.last_test_message;
      return copy as T;
    });
}

export function createCloudProviderConfigRuntime(deps: {
  readScope?: () => string | null;
  readOrigin?: () => string;
  isNative?: () => boolean;
  fetchASRProfiles?: () => Promise<CloudASRProfile[]>;
  fetchAIProviders?: () => Promise<CloudAIProvider[]>;
  persistent?: ReturnType<typeof createPersistentCacheDriver>;
  now?: () => number;
  freshTtlMs?: number;
} = {}) {
  const readScope = deps.readScope ?? activeCloudCacheScope;
  const readOrigin = deps.readOrigin ?? activeCloudOrigin;
  const isNative = deps.isNative ?? (() => Capacitor.isNativePlatform());
  const fetchASR = deps.fetchASRProfiles ?? (async () => {
    const rows = await cloudApi<CloudASRProfile[]>('/api/asr/providers');
    return Array.isArray(rows) ? rows : [];
  });
  const fetchAI = deps.fetchAIProviders ?? (async () => {
    const rows = await cloudApi<CloudAIProvider[]>('/api/ai/providers');
    return Array.isArray(rows) ? rows : [];
  });
  const persistent = deps.persistent ?? defaultPersistentCache;
  const now = deps.now ?? Date.now;
  const freshTtlMs = deps.freshTtlMs ?? PROVIDER_CONFIG_TTL_MS;

  const asrStore = createCloudSwrStore<CloudASRProfile[]>({
    namespace: 'cloud-asr-providers',
    readScope,
    persistent,
    now,
    freshTtlMs,
    maxMemoryEntries: 2,
    maxPersistentEntries: 2,
    maxEntryChars: 64_000,
    fetcher: () => fetchASR(),
    serializeForStorage: sanitizeProvidersForStorage,
  });

  const aiStore = createCloudSwrStore<CloudAIProvider[]>({
    namespace: 'cloud-ai-providers',
    readScope,
    persistent,
    now,
    freshTtlMs,
    maxMemoryEntries: 2,
    maxPersistentEntries: 2,
    maxEntryChars: 64_000,
    fetcher: () => fetchAI(),
    serializeForStorage: sanitizeProvidersForStorage,
  });

  function warm(): void {
    const scope = readScope();
    if (!isNative() || !isValidCloudCacheScope(scope)) return;
    asrStore.warm('profiles');
    aiStore.warm('providers');
  }

  function warmAI(): void {
    const scope = readScope();
    if (!isNative() || !isValidCloudCacheScope(scope)) return;
    aiStore.warm('providers');
  }

  function seedAIFromDetail(detail: { ai?: { settings?: Record<string, unknown> } } | null | undefined): void {
    const scope = readScope();
    if (!isValidCloudCacheScope(scope)) return;
    if (aiStore.peek('providers') !== undefined) return;
    const rawProviders = detail?.ai?.settings?.providers;
    if (!Array.isArray(rawProviders) || rawProviders.length === 0) return;
    const valid = rawProviders.filter((item): item is CloudAIProvider => (
      Boolean(item && typeof item === 'object')
      && Number.isSafeInteger(Number((item as Record<string, unknown>).id))
      && Number((item as Record<string, unknown>).id) > 0
    ));
    if (valid.length > 0) {
      aiStore.write('providers', valid);
    }
  }

  async function readASRProfiles(options?: { signal?: AbortSignal; force?: boolean }): Promise<CloudASRProfile[]> {
    const rows = await asrStore.read('profiles', options);
    return Array.isArray(rows) ? rows : [];
  }

  async function readAIProviders(options?: { signal?: AbortSignal; force?: boolean }): Promise<CloudAIProvider[]> {
    const rows = await aiStore.read('providers', options);
    return Array.isArray(rows) ? rows : [];
  }

  async function resolveProcessingProviders(options: {
    transcriptReady: boolean;
    signal?: AbortSignal;
  }): Promise<{ asrProfile: CloudASRProfile | null; aiProvider: CloudAIProvider | null }> {
    if (options.transcriptReady) {
      const hadCachedAI = aiStore.peek('providers') !== undefined;
      let aiRows = await readAIProviders({ signal: options.signal });
      let aiProvider = effectiveAIProvider(aiRows);
      if (!aiProvider && hadCachedAI) {
        aiRows = await readAIProviders({ signal: options.signal, force: true });
        aiProvider = effectiveAIProvider(aiRows);
      }
      return { asrProfile: null, aiProvider };
    }

    const hadCached = asrStore.peek('profiles') !== undefined || aiStore.peek('providers') !== undefined;
    let [asrRows, aiRows] = await Promise.all([
      readASRProfiles({ signal: options.signal }),
      readAIProviders({ signal: options.signal }),
    ]);
    let asrProfile = effectiveASRProfile(asrRows);
    let aiProvider = effectiveAIProvider(aiRows);
    if ((!asrProfile || !aiProvider) && hadCached) {
      [asrRows, aiRows] = await Promise.all([
        readASRProfiles({ signal: options.signal, force: true }),
        readAIProviders({ signal: options.signal, force: true }),
      ]);
      asrProfile = effectiveASRProfile(asrRows);
      aiProvider = effectiveAIProvider(aiRows);
    }
    return { asrProfile, aiProvider };
  }

  async function readKnowledgeModels(options?: { signal?: AbortSignal; force?: boolean }): Promise<CloudKnowledgeModelItem[]> {
    const hadCached = !options?.force && aiStore.peek('providers') !== undefined;
    let rows = await readAIProviders(options);
    let usable = mapUsableKnowledgeModels(rows, readOrigin());
    if (!usable.length && hadCached) {
      rows = await readAIProviders({ signal: options?.signal, force: true });
      usable = mapUsableKnowledgeModels(rows, readOrigin());
    }
    return usable;
  }

  function invalidateASR(): void {
    asrStore.invalidate('profiles');
  }

  function invalidateAI(): void {
    aiStore.invalidate('providers');
  }

  function invalidateAll(): void {
    invalidateASR();
    invalidateAI();
  }

  function clear(options?: { memoryOnly?: boolean }): void {
    asrStore.clear(options);
    aiStore.clear(options);
  }

  return {
    warm,
    warmAI,
    seedAIFromDetail,
    readASRProfiles,
    readAIProviders,
    resolveProcessingProviders,
    readKnowledgeModels,
    invalidateASR,
    invalidateAI,
    invalidateAll,
    clear,
  };
}

export const defaultCloudProviderConfig = createCloudProviderConfigRuntime();

registerCloudScopeClearHandler(() => {
  defaultCloudProviderConfig.clear({ memoryOnly: true });
});

export function warmCloudProviderConfig(): void {
  defaultCloudProviderConfig.warm();
}

export function warmCloudAIProviders(): void {
  defaultCloudProviderConfig.warmAI();
}

export function seedCloudAIProvidersFromDetail(
  detail: { ai?: { settings?: Record<string, unknown> } } | null | undefined,
): void {
  defaultCloudProviderConfig.seedAIFromDetail(detail);
}

export function invalidateCloudASRProfiles(): void {
  defaultCloudProviderConfig.invalidateASR();
}

export function invalidateCloudAIProviders(): void {
  defaultCloudProviderConfig.invalidateAI();
}

export function invalidateCloudProviderConfig(): void {
  defaultCloudProviderConfig.invalidateAll();
}

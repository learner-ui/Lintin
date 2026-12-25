import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { useDeviceLibraryEpisodes } from './use-device-library';
import { MobileLibraryEpisode } from './MobileLibraryEpisode';
import { useLibraryReturnPosition } from '../../../../web/app/dashboard/episodes/use-library-return-position';
import { hashRouteURL } from '../navigation/hash-route-url';
import { sharedLibraryEpisode } from './shared-library-episode';
import { LibraryEpisodesToolbar } from '../../../../web/app/dashboard/episodes/library-episodes-toolbar';
import { EPISODE_API_STATE, PAGE_SIZE, SEARCH_VIEWS, normalizeEpisodeTitle } from '../../../../web/app/dashboard/episodes/library-episode-selection';
import { useLibrarySelection } from './use-library-selection';
import { deviceLibraryState, onLibraryChanged, refreshDeviceSubscriptions } from './native-library';

/** Web `dashboard/episodes/page.tsx` backed by the cloud account library. */
export function DeviceLibrary() {
  const { text } = useLanguage();
  const selection = useLibrarySelection();
  const { view, filter, query, queryDraft, visibleCount } = selection;
  const { items: episodes, loading, refreshing, error: loadError, refresh: loadEpisodes } = useDeviceLibraryEpisodes(EPISODE_API_STATE[view]);
  const captureReturn = useLibraryReturnPosition({ view, filter, query, queryDraft, visibleCount }, selection.restoreSelection, loading, hashRouteURL);
  const [dismissing, setDismissing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const lifetime = useRef<object | null>(null);
  const pending = useRef(false);
  const syncPending = useRef(false);
  const latestLoad = useRef(loadEpisodes);
  useEffect(() => { latestLoad.current = loadEpisodes; });
  useEffect(() => { const token = {}; lifetime.current = token; return () => { lifetime.current = null; }; }, [view]);
  // A background subscription pass (app activation) changed the library.
  useEffect(() => onLibraryChanged(() => { void latestLoad.current(); }), []);
  async function dismissInbox() {
    if (pending.current) return;
    pending.current = true; setDismissing(true); setError('');
    const token = lifetime.current;
    try { await deviceLibraryState.dismiss(); if (lifetime.current === token) await loadEpisodes(); }
    catch (reason) { if (lifetime.current === token) setError(reason instanceof Error ? reason.message : text('无法清空收件箱', 'Could not dismiss inbox')); }
    finally { pending.current = false; if (lifetime.current !== null) setDismissing(false); }
  }
  async function refresh() {
    // Single flight: two taps land before React re-renders the disabled button.
    if (syncPending.current) return;
    syncPending.current = true; setSyncing(true); setError('');
    const token = lifetime.current;
    try {
      const { failed } = await refreshDeviceSubscriptions();
      if (failed && lifetime.current === token) setError(text(`${failed} 个播客暂时无法更新，已保留现有节目。`, `${failed} podcasts could not be updated; existing episodes are kept.`));
    } catch (reason) {
      if (lifetime.current === token) setError(reason instanceof Error ? reason.message : text('资料库暂时无法刷新，请重试。', 'Could not refresh the library.'));
    } finally {
      syncPending.current = false; setSyncing(false);
      void latestLoad.current();
    }
  }
  const visible = episodes.filter(episode => {
    if (filter === 'ready' && !sharedLibraryEpisode(episode).workspace_ready) return false;
    return !SEARCH_VIEWS.has(view) || normalizeEpisodeTitle(episode.title).includes(normalizeEpisodeTitle(query));
  });
  return <div className="library-page podwise-library-page episodes-library-page" onClickCapture={captureReturn}>
    <LibraryEpisodesToolbar view={view} filter={filter} queryDraft={queryDraft} refreshing={refreshing || syncing}
      dismissing={dismissing} selectView={next => { setError(''); selection.selectView(next); }}
      onRefresh={() => { void refresh(); }} onFilter={value => { selection.setVisibleCount(PAGE_SIZE); selection.setFilter(value); }}
      onDismiss={() => { void dismissInbox(); }} onQueryDraft={selection.setQueryDraft}
      onSearch={event => { event.preventDefault(); selection.setVisibleCount(PAGE_SIZE); selection.setQuery(queryDraft); void loadEpisodes(); }} />
    {error || loadError ? <div role="alert" className="library-inline-state is-error">{error || loadError}</div> : null}
    {loading ? <div className="library-inline-state">{text('正在读取资料库…', 'Loading library…')}</div> : (
      <div className="podwise-library-list">
        {visible.slice(0, visibleCount).map(episode => (
          <MobileLibraryEpisode key={episode.id} view={view} episode={episode} onChanged={() => { void loadEpisodes(); }} />
        ))}
        {!visible.length ? <div className="library-inline-state"><strong>{text('这里还没有节目', 'No episodes here yet')}</strong></div> : null}
        {visibleCount < visible.length ? <button type="button" className="library-load-more" onClick={() => selection.setVisibleCount(count => count + PAGE_SIZE)}>{text('加载更多', 'Load more')}</button> : null}
      </div>
    )}
  </div>;
}

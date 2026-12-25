import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';
import { EPISODE_VIEWS, PAGE_SIZE, type EpisodeView, type FilterValue } from '../../../../web/app/dashboard/episodes/library-episode-selection';
import type { LibrarySelection } from '../../../../web/app/dashboard/episodes/use-library-return-position';

/** UI selection only; repository partitions remain Native-owned. */
export function useLibrarySelection() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('view');
  const view: EpisodeView = EPISODE_VIEWS.includes(requested as EpisodeView) ? requested as EpisodeView : 'inbox';
  const [filter, setFilter] = useState<FilterValue>('all');
  const [query, setQuery] = useState('');
  const [queryDraft, setQueryDraft] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const changeRouteView = useCallback((next: EpisodeView) => {
    setParams(previous => { const result = new URLSearchParams(previous); result.set('view', next); return result; }, { replace: true });
  }, [setParams]);
  const restoreSelection = useCallback((saved: LibrarySelection) => {
    // The source history URL already owns the view; restoring it must not rewrite that entry.
    setFilter(saved.filter === 'ready' ? 'ready' : 'all');
    setQuery(saved.query); setQueryDraft(saved.queryDraft);
    // Native has no Web API 300-row cap; keep later pages reachable after Back as well.
    setVisibleCount(Math.max(PAGE_SIZE, Number.isSafeInteger(saved.visibleCount) ? saved.visibleCount : PAGE_SIZE));
  }, []);
  function selectView(next: EpisodeView) {
    if (next === view) return;
    setFilter('all'); setQuery(''); setQueryDraft(''); setVisibleCount(PAGE_SIZE);
    changeRouteView(next);
  }
  return { view, filter, query, queryDraft, visibleCount, selectView, restoreSelection,
    setFilter, setQuery, setQueryDraft, setVisibleCount };
}

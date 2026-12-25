import './search-styles';
import { useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { createContentSearch } from '../../../../packages/podcast-domain/src/content-search-core';
import { SearchWorkbenchSurface, type SearchNavigation } from '../../../../web/app/dashboard/search/search-workbench-surface';
import { nativeSearch } from '../discovery/native-discovery';

// One module-level core, like Web: its 60-second cache survives leaving and returning to search.
const prepare = createContentSearch({ local: nativeSearch.local, directory: nativeSearch.directory });

/** Web global search over device titles/transcripts and the Apple directory, submitted by the user. */
export function DeviceSearch() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const navigation = useMemo<SearchNavigation>(() => ({
    push: path => { void navigate(path); },
    replace: path => { void navigate(path, { replace: true, preventScrollReset: true }); },
  }), [navigate]);
  return <SearchWorkbenchSurface prepare={prepare} routeQuery={params.get('q') || ''} requestedTab={params.get('tab')} navigation={navigation} />;
}

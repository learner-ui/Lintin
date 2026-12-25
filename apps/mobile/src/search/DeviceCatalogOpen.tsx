import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { CatalogOpenSurface, type CatalogOpenPort } from '../../../../web/app/dashboard/catalog/open/catalog-open-surface';
import { nativeSearch } from '../discovery/native-discovery';
// Next's catalog layout imports the destination detail styles; this route has no Next layout.
import '../../../../web/app/episode-workspace-loading.css';

/** Opening an Apple result publishes its public metadata on the device, then replaces this route with it. */
export function DeviceCatalogOpen() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(0);
  const port = useMemo<CatalogOpenPort>(() => ({
    resolve: (identity, signal) => nativeSearch.resolve(identity, signal),
    navigation: { replace: path => { void navigate(path, { replace: true }); }, back: () => { void navigate(-1); } },
    retry: () => setAttempt(value => value + 1),
  }), [navigate]);
  return <CatalogOpenSurface key={attempt} queryString={params.toString()} port={port} />;
}

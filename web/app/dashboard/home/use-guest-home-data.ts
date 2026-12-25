"use client";

import { createContext, useContext } from "react";
import type { PublicHomeResponse } from "../../../lib/public-view";
import { api } from "../../../lib/api";
import { loadGuestHomeData, mergeHomeData, type HomeDataLoadResult } from "../../../lib/home-data";
import { useHostedSession } from "../../../features/accounts/session-context";
import { useDiscoveryResource, warmDiscoveryResource } from "../../../features/discovery/use-discovery-resource";

async function load(signal: AbortSignal, previous: HomeDataLoadResult | undefined) {
  const next = await loadGuestHomeData({ request: api, signal });
  return mergeHomeData(next, previous);
}

const Initial = createContext<PublicHomeResponse | undefined>(undefined);
export const InitialPublicHome = Initial.Provider;

/** The guest home reads only the public projection; no personal request exists. */
export function useGuestHomeData() {
  const initial = useContext(Initial);
  const { mode } = useHostedSession();
  // When SSR already supplied `initial` and a session cookie is being verified (`loading`),
  // avoid firing an extra `/api/public/home` read that is discarded once member auth settles.
  const shouldFetch = mode !== "loading" || !initial;
  const resource = useDiscoveryResource("home:guest-public", load, shouldFetch);
  return { ...resource, data: resource.data ?? (initial ? { podcasts: null, episodes: null, discovery: initial, failures: [] } : undefined),
    loading: !initial && resource.loading };
}

export function warmGuestHomeData() {
  warmDiscoveryResource("home:guest-public", load);
}

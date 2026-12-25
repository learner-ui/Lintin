"use client";

import { api } from "../../../lib/api";
import { loadHomeData, mergeHomeData, type HomeDataLoadResult } from "../../../lib/home-data";
import { useDiscoveryResource, warmDiscoveryResource } from "../../../features/discovery/use-discovery-resource";

async function load(signal: AbortSignal, previous: HomeDataLoadResult | undefined) {
  const next = await loadHomeData({ request: api, signal });
  if (next.failures.length) console.warn("[home] data sources unavailable", next.failures.map(({ resource }) => resource));
  // A failed source keeps its last successful snapshot; a successful empty source clears it.
  return mergeHomeData(next, previous);
}

export function useHomeData() {
  return useDiscoveryResource("home:public-and-library", load);
}

export function warmHomeData() {
  warmDiscoveryResource("home:public-and-library", load);
}

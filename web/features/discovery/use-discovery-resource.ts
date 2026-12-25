"use client";

import { useMemo } from "react";
import { api } from "../../lib/api";
import { useDiscoveryResource, warmDiscoveryResource } from "./use-discovery-cache";

export { useDiscoveryResource, warmDiscoveryResource } from "./use-discovery-cache";

export function useDiscoveryQuery<T>(path: string) {
  const loader = useMemo(() => (signal: AbortSignal) => api<T>(path, { signal }), [path]);
  return useDiscoveryResource(path, loader);
}

export function warmDiscoveryQuery<T>(path: string) {
  warmDiscoveryResource(path, (signal: AbortSignal) => api<T>(path, { signal }));
}

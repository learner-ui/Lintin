"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useDiscoveryQuery } from "../../../features/discovery/use-discovery-resource";
import type { DiscoveryEpisode, DiscoveryPodcast } from "../../../lib/discovery";
import { DiscoveryPageSurface, type DiscoveryKind, type DiscoveryListRequest, type DiscoveryListResource } from "./discovery-page-surface";

const pendingList: DiscoveryListResource = { data: undefined, loading: true, error: "", retry: () => undefined };
const usePendingDiscoveryList = () => pendingList;

function useHttpDiscoveryList({ kind, category, language }: DiscoveryListRequest) {
  const categoryQuery = `${category ? `&category=${encodeURIComponent(category)}` : ""}&language=${language}`;
  const path = kind === "podcasts"
    ? `/api/discovery/podcasts?limit=100${categoryQuery}`
    : `/api/discovery/episodes?kind=${kind === "latest" ? "latest" : "popular"}&limit=${kind === "latest" ? 60 : 100}${categoryQuery}`;
  return useDiscoveryQuery<DiscoveryEpisode[] | DiscoveryPodcast[]>(path);
}

function DiscoveryPageQuery({ kind }: { kind: DiscoveryKind }) {
  const search = useSearchParams();
  return <DiscoveryPageSurface kind={kind} category={search.get("category")} useList={useHttpDiscoveryList} />;
}

export function DiscoveryPage({ kind }: { kind: DiscoveryKind }) {
  return <Suspense fallback={<DiscoveryPageSurface kind={kind} category={null} useList={usePendingDiscoveryList} />}>
    <DiscoveryPageQuery kind={kind} />
  </Suspense>;
}

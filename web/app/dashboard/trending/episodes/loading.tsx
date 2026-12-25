"use client";

import { DiscoveryPageSurface, type DiscoveryListResource } from "../discovery-page-surface";

const loading: DiscoveryListResource = { data: undefined, loading: true, error: "", retry: () => undefined };
const useLoadingList = () => loading;

export default function TrendingEpisodesLoading() {
  return <DiscoveryPageSurface kind="episodes" category={null} useList={useLoadingList} />;
}

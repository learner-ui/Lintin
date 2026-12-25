"use client";

import { DiscoveryPageSurface, type DiscoveryListResource } from "../discovery-page-surface";

const loading: DiscoveryListResource = { data: undefined, loading: true, error: "", retry: () => undefined };
const useLoadingList = () => loading;

export default function TrendingLatestLoading() {
  return <DiscoveryPageSurface kind="latest" category={null} useList={useLoadingList} />;
}

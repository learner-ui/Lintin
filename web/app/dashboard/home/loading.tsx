"use client";

import { AddContentWorkbench } from "../../../components/AddContentWorkbench";
import { usePublicBrowsing } from "../../../features/accounts/session-context";
import { HomeSurface, type HomeSurfaceResource } from "./home-surface";

const loading: HomeSurfaceResource = { data: undefined, loading: true, error: "", retry: () => undefined };
const useLoadingHome = () => loading;

/** Same Home structure and per-section skeletons while the public SSR read waits. */
export default function HomeLoading() {
  const guest = usePublicBrowsing();
  return <div data-home-loading="true"><HomeSurface guest={guest} useHomeData={useLoadingHome} addContent={<AddContentWorkbench compact />} /></div>;
}

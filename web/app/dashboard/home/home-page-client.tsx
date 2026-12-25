"use client";

import type { PublicHomeResponse } from "../../../lib/public-view";
import { SiteFooter } from "../../../components/SiteFooter";
import { InitialPublicHome } from "./use-guest-home-data";
import { AddContentWorkbench } from "../../../components/AddContentWorkbench";
import { HomeSurface } from "./home-surface";
import { useHomeData } from "./use-home-data";
import { useGuestHomeData } from "./use-guest-home-data";
import { betaReadOnly } from "../../../features/beta/beta-mode";
import { useHostedSession } from "../../../features/accounts/session-context";

export default function HomePageClient({ initial }: { initial?: PublicHomeResponse }) {
  const session = useHostedSession();
  if (session.mode !== "member" && session.mode !== "local") {
    return <InitialPublicHome value={initial}><HomeSurface guest useHomeData={useGuestHomeData} addContent={<AddContentWorkbench compact />} /><SiteFooter /></InitialPublicHome>;
  }
  return <><HomeSurface useHomeData={useHomeData} addContent={betaReadOnly ? null : <AddContentWorkbench compact />} />{session.mode === "member" && <SiteFooter />}</>;
}

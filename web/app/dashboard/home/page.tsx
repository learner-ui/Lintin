import HomePageClient from "./home-page-client";
import { publicPageData } from "../../../features/accounts/session-server";
import type { PublicHomeResponse } from "../../../lib/public-view";

export default async function HomePage() {
  return <HomePageClient initial={await publicPageData<PublicHomeResponse>("/api/public/home")} />;
}

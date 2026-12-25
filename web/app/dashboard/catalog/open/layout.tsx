import type { ReactNode } from "react";
import EpisodeDetailLayout from "../../episodes/[id]/layout";
import PodcastDetailLayout from "../../podcasts/[id]/layout";

export default function CatalogOpenLayout({ children }: { children: ReactNode }) {
  return <EpisodeDetailLayout><PodcastDetailLayout>{children}</PodcastDetailLayout></EpisodeDetailLayout>;
}

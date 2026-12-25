import { EpisodePageClient } from "./episode-page-client";
import { notFound } from "next/navigation";

export default async function EpisodePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const episodeId = Number(id);
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(episodeId) || episodeId <= 0) notFound();
  return <EpisodePageClient episodeId={episodeId} />;
}

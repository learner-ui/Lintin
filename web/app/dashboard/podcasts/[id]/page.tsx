import { PodcastPageClient } from "./podcast-page-client";

export default async function PodcastPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PodcastPageClient podcastId={Number(id)} />;
}

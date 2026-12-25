import { BrowserOfflineEpisode } from "../../../../features/offline/browser-offline-episode";
import { notFound } from "next/navigation";

export default async function DownloadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) notFound();
  return <BrowserOfflineEpisode key={id} id={Number(id)} />;
}

import { ClipDetail } from "./clip-detail";

export default async function ClipPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClipDetail key={id} clipId={id} />;
}

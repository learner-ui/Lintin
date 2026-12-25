import { SharedClip } from "./shared-clip";
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <SharedClip key={token} token={token} />;
}

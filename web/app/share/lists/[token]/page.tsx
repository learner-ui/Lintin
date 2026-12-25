import { SharedList } from "./shared-list";

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <SharedList key={token} token={token} />;
}

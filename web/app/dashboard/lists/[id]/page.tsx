import CollectionDetail from "./collection-detail";
import { parseListKind } from "../../../../lib/list-kind";

export default async function CollectionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ kind?: string | string[] }> }) {
  const { id } = await params;
  const { kind } = await searchParams;
  return <CollectionDetail listId={Number(id)} requestedKind={parseListKind(kind)} />;
}

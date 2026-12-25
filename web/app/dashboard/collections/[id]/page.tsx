import EditorialCollectionDetail from "./collection-detail";

export default async function EditorialCollectionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <EditorialCollectionDetail collectionId={id} />;
}

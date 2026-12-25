"use client";

import { useDiscoveryQuery } from "../../../features/discovery/use-discovery-resource";
import type { DiscoveryCollection } from "../../../lib/discovery";
import { EditorialCollectionsSurface } from "./collections-surface";

// The index lists every published collection like the reference (42 today); the API default is 20.
const useCollections = () => useDiscoveryQuery<DiscoveryCollection[]>("/api/discovery/collections?limit=100");

export default function EditorialCollectionsPage() {
  return <EditorialCollectionsSurface useCollections={useCollections} />;
}

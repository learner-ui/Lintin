import { Suspense } from "react";
import CatalogOpen from "./catalog-open";
import { CatalogOpenLoading } from "./catalog-open-loading";

export default function CatalogOpenPage() {
  return (
    <Suspense fallback={<CatalogOpenLoading kind="episode" />}>
      <CatalogOpen />
    </Suspense>
  );
}

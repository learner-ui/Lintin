"use client";

import Link from "../features/accounts/episode-link";
import { useRequireMember } from "../features/accounts/member-action";
import { prefetchWebRoute } from "../features/navigation/web-route-intent";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useMemo } from "react";
import { ImportFlowDialog } from "./ImportFlowDialog";
import { AddContentWorkbenchSurface, type AddContentOptions } from "./AddContentWorkbenchSurface";

export function AddContentWorkbench(props: AddContentOptions) {
  const router = useRouter();
  const requireMember = useRequireMember();
  useEffect(() => {
    if (!props.compact) prefetchWebRoute(router, "/dashboard/search");
  }, [props.compact, router]);
  const navigation = useMemo(() => ({
    push: (path: string) => startTransition(() => router.push(path)),
  }), [router]);
  return <AddContentWorkbenchSurface {...props} Link={Link} navigation={navigation} authorizeImport={requireMember} ImportFlowDialog={ImportFlowDialog} />;
}

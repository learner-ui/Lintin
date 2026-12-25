"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useWorkspaceNavigationState, type UseWorkspaceNavigationOptions } from "./use-workspace-navigation-state";

const readURL = () => new URL(window.location.href);

/** Next owns Web URL writes; the shared hook owns the unchanged workspace state machine. */
export function useWorkspaceNavigation(options: UseWorkspaceNavigationOptions) {
  const router = useRouter();
  const searchParams = useSearchParams();
  return useWorkspaceNavigationState(options, { router, searchParams, readURL });
}

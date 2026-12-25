"use client";

import { useEffect } from "react";

import { RouteError } from "../../components/RouteError";

/** Rendered inside `dashboard/layout.tsx`, so the shell and player stay mounted. */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Dashboard route failed to render", error);
  }, [error]);

  return <RouteError digest={error.digest} onRetry={reset} />;
}

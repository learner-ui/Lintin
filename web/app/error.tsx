"use client";

import { useEffect } from "react";

import { RouteError } from "../components/RouteError";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Route failed to render", error);
  }, [error]);

  return <RouteError digest={error.digest} onRetry={reset} fullHeight />;
}

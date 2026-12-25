"use client";

import { RouteError } from "../components/RouteError";

export default function NotFound() {
  return <RouteError variant="not-found" fullHeight />;
}

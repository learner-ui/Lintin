"use client";

import { RouteError } from "../../components/RouteError";

/** Unknown dashboard paths keep the shell instead of falling back to the root 404. */
export default function DashboardNotFound() {
  return <RouteError variant="not-found" />;
}

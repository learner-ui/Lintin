"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import type { WorkspaceMode } from "./episode-types";
import styles from "./episode-workspace-transition.module.css";

const subscribe = () => () => {};
const client = () => true;
const server = () => false;

/** One route frame survives the loading → ready handoff and mode changes. */
export function EpisodeWorkspaceFrame({ mode, reversed, ready = false, children }: {
  mode: WorkspaceMode;
  reversed: boolean;
  ready?: boolean;
  children: ReactNode;
}) {
  const hydrated = useSyncExternalStore(subscribe, client, server);
  return <div
    className={["episode-layout", styles.frame, ready ? styles.loaded : "", mode !== "content" ? "is-split" : "", mode === "player" ? "mode-player" : "", reversed ? "is-reversed" : ""].filter(Boolean).join(" ")}
    style={{ visibility: hydrated ? undefined : "hidden" }}
  >{children}</div>;
}

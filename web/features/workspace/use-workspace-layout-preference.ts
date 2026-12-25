"use client";

import { useSyncExternalStore } from "react";
import {
  readWorkspaceLayout,
  WORKSPACE_DESKTOP_MEDIA_QUERY,
  WORKSPACE_LAYOUT_PREFERENCE_KEY,
  writeWorkspaceLayout,
  type WorkspaceMode,
} from "./workspace-layout-preference";

const CHANGE_EVENT = "pnlab:workspace-layout";
let sessionMode: WorkspaceMode | null = null;

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

function snapshot(): WorkspaceMode {
  sessionMode ??= readWorkspaceLayout(storage()) ?? "content";
  return sessionMode;
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== WORKSPACE_LAYOUT_PREFERENCE_KEY && event.key !== null) return;
    sessionMode = readWorkspaceLayout(storage()) ?? "content";
    listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

function setMode(mode: WorkspaceMode) {
  sessionMode = mode;
  writeWorkspaceLayout(storage(), mode);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribeViewport(listener: () => void) {
  const query = window.matchMedia(WORKSPACE_DESKTOP_MEDIA_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

const desktopSnapshot = () => window.matchMedia(WORKSPACE_DESKTOP_MEDIA_QUERY).matches;
const serverMode = (): WorkspaceMode => "content";
const serverDesktop = () => false;

export function useWorkspaceDesktop() {
  return useSyncExternalStore(subscribeViewport, desktopSnapshot, serverDesktop);
}

export function useWorkspaceLayoutPreference() {
  const preference = useSyncExternalStore(subscribe, snapshot, serverMode);
  const desktop = useWorkspaceDesktop();
  return { preference, desktop, setMode };
}

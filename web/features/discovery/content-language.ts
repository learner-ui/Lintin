"use client";
import { useSyncExternalStore } from "react";

const key = "pnlab-preferred-content-language";
const changed = "pnlab-content-language-change";
export const contentLanguages = ["all", "en", "zh", "ja", "ko"] as const;
export type ContentLanguage = typeof contentLanguages[number];
function read(): ContentLanguage {
  const value = window.localStorage.getItem(key);
  return contentLanguages.includes(value as ContentLanguage) ? value as ContentLanguage : "all";
}
function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(changed, notify);
  return () => { window.removeEventListener("storage", notify); window.removeEventListener(changed, notify); };
}
export function useContentLanguage() {
  return useSyncExternalStore(subscribe, read, () => "all" as ContentLanguage);
}
export function readContentLanguage(): ContentLanguage {
  return typeof window === "undefined" ? "all" : read();
}
export function setContentLanguage(value: ContentLanguage) {
  window.localStorage.setItem(key, value);
  window.dispatchEvent(new Event(changed));
}

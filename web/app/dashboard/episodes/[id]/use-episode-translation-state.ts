"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AUTO_TRANSLATION_KEY, automaticTranslationLanguage } from "../../../../lib/translation-display-preference";
import {
  detectTranscriptDisplayLanguage,
  transcriptLanguageLabel,
  type TranscriptDisplayLanguage,
} from "../../../../lib/transcript-blocks";
import type {
  EpisodeDetail,
  EpisodeTranslationDisplayMode,
  EpisodeTranslationRun,
} from "./episode-types";
import { translatedSentenceMap } from "./episode-translation";

const TRANSLATION_OPTIONS: EpisodeTranslationRun[] = [
  { language_code: "en", language_label: "English", short_code: "EN", status: "MISSING" },
  { language_code: "zh-Hans", language_label: "简体中文", short_code: "简", status: "MISSING" },
  { language_code: "zh-Hant", language_label: "繁體中文", short_code: "繁", status: "MISSING" },
  { language_code: "ja", language_label: "日本語", short_code: "JP", status: "MISSING" },
  { language_code: "ko", language_label: "한국어", short_code: "KO", status: "MISSING" },
];

function emptyTranslationOptions(): EpisodeTranslationRun[] {
  return TRANSLATION_OPTIONS.map((item) => ({ ...item }));
}

function replaceTranslationRun(
  translations: EpisodeTranslationRun[],
  next: EpisodeTranslationRun,
): EpisodeTranslationRun[] {
  const fallback = TRANSLATION_OPTIONS.find((item) => item.language_code === next.language_code);
  const normalized = fallback
    ? { ...fallback, ...next, language_label: fallback.language_label, short_code: fallback.short_code }
    : next;
  return translations.map((item) => item.language_code === next.language_code ? normalized : item);
}

function mergeTranslationOptions(items: EpisodeTranslationRun[]): EpisodeTranslationRun[] {
  const byLanguage = new Map(items.map((item) => [item.language_code, item]));
  return TRANSLATION_OPTIONS.map((fallback) => ({
    ...fallback,
    ...(byLanguage.get(fallback.language_code) || {}),
    // Labels and badges are part of the product contract, not provider output.
    language_label: fallback.language_label,
    short_code: fallback.short_code,
  }));
}

function translationTargetsForSourceLanguage(
  translations: EpisodeTranslationRun[],
  sourceLanguage: TranscriptDisplayLanguage,
) {
  const targets = translations.filter((item) => item.language_code !== sourceLanguage);
  // The target list is a local product contract. English episodes must always
  // expose Simplified Chinese, even before the API language matrix arrives.
  if (sourceLanguage === "en" && !targets.some((item) => item.language_code === "zh-Hans")) {
    const simplifiedChinese = TRANSLATION_OPTIONS.find((item) => item.language_code === "zh-Hans");
    if (simplifiedChinese) return [simplifiedChinese, ...targets];
  }
  return targets;
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

/** Transport for the shared translation state; Web binds the HTTP API, iOS the device plugin. */
export type EpisodeTranslationPorts = {
  list: (episodeId: number, signal?: AbortSignal) => Promise<EpisodeTranslationRun[]>;
  /** Model choice and consent before the language is shown as running; `null` means no model is configured. */
  authorize: (languageCode: string, signal: AbortSignal) => string | null | Promise<string | null>;
  translate: (episodeId: number, languageCode: string, provider: string, signal: AbortSignal) => Promise<EpisodeTranslationRun>;
};

export type EpisodeTranslationStateOptions = {
  episodeId: number;
  /** Wait for the server's content access decision before reading translations. */
  enabled?: boolean;
  sentences: EpisodeDetail["sentences"];
  ports: EpisodeTranslationPorts;
  text: (chinese: string, english: string) => string;
  notify: (message: string) => void;
  notifyError: (message: string) => void;
};

/** Shared translation state for the Web and iOS episode workspaces; the transport is injected. */
export function useEpisodeTranslationState({
  episodeId,
  enabled = true,
  sentences,
  ports,
  text,
  notify,
  notifyError,
}: EpisodeTranslationStateOptions) {
  const [translations, setTranslations] = useState<EpisodeTranslationRun[]>(emptyTranslationOptions);
  const [activeLanguageCode, setActiveLanguageCode] = useState<string | null>(null);
  const [displayMode, setDisplayMode] = useState<EpisodeTranslationDisplayMode>("bilingual");
  const [preferencesLoadedFor, setPreferencesLoadedFor] = useState<number | null>(null);
  const hasEpisodePreferenceRef = useRef(false);
  const activeEpisodeIdRef = useRef(episodeId);
  const actionControllersRef = useRef(new Set<AbortController>());
  useLayoutEffect(() => {
    activeEpisodeIdRef.current = episodeId;
  }, [episodeId]);

  const sourceLanguage = useMemo(
    () => detectTranscriptDisplayLanguage(sentences),
    [sentences],
  );
  const sourceLanguageLabel = transcriptLanguageLabel(sourceLanguage);
  const targets = useMemo(
    () => translationTargetsForSourceLanguage(translations, sourceLanguage),
    [sourceLanguage, translations],
  );
  const activeRun = (enabled && translations.find((item) => (
    item.language_code === activeLanguageCode
    && item.status === "SUCCEEDED"
    && item.output
  ))) || null;
  const activeTranslation = activeRun?.output || null;
  const effectiveDisplayMode: EpisodeTranslationDisplayMode = activeTranslation
    ? displayMode
    : "hidden";
  const sentenceTranslations = useMemo(
    () => translatedSentenceMap(activeTranslation),
    [activeTranslation],
  );

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!enabled) return emptyTranslationOptions();
    const requestedEpisodeId = episodeId;
    const items = await ports.list(requestedEpisodeId, signal);
    const merged = mergeTranslationOptions(items);
    if (signal?.aborted || activeEpisodeIdRef.current !== requestedEpisodeId) return merged;
    setTranslations(merged);
    setActiveLanguageCode((current) => current && merged.some((item) => (
      item.language_code === current && item.status === "SUCCEEDED" && item.output
    )) ? current : automaticTranslationLanguage(window.localStorage.getItem(AUTO_TRANSLATION_KEY), hasEpisodePreferenceRef.current, merged));
    return merged;
  }, [episodeId, ports, enabled]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const storageKey = `pnlab-episode-translation:${episodeId}`;
    const frame = window.requestAnimationFrame(() => {
      if (controller.signal.aborted) return;
      setTranslations(emptyTranslationOptions());
      setActiveLanguageCode(null);
      setDisplayMode("bilingual");
      setPreferencesLoadedFor(null);
      try {
        hasEpisodePreferenceRef.current = window.localStorage.getItem(storageKey) !== null;
        const stored = JSON.parse(window.localStorage.getItem(storageKey) || "null") as {
          languageCode?: unknown;
          displayMode?: unknown;
        } | null;
        const storedMode = String(stored?.displayMode);
        if (storedMode === "hidden") {
          setActiveLanguageCode(null);
        } else if (typeof stored?.languageCode === "string") {
          setActiveLanguageCode(stored.languageCode);
        }
        if (["hidden", "bilingual", "translation_only"].includes(storedMode)) {
          setDisplayMode(storedMode as EpisodeTranslationDisplayMode);
        }
      } catch {
        window.localStorage.removeItem(storageKey);
      }
      setPreferencesLoadedFor(episodeId);
      void refresh(controller.signal).catch((error: unknown) => {
        if (!controller.signal.aborted && !isAbortError(error)) {
          notifyError(error instanceof Error ? error.message : String(error));
        }
      });
    });
    return () => {
      controller.abort();
      window.cancelAnimationFrame(frame);
    };
  }, [episodeId, notifyError, refresh, enabled]);

  useEffect(() => {
    if (!enabled || preferencesLoadedFor !== episodeId) return;
    window.localStorage.setItem(`pnlab-episode-translation:${episodeId}`, JSON.stringify({
      languageCode: activeLanguageCode,
      displayMode,
    }));
  }, [activeLanguageCode, displayMode, episodeId, preferencesLoadedFor, enabled]);

  const hasRunningTranslation = translations.some((item) => item.status === "RUNNING");
  useEffect(() => {
    if (!enabled || !hasRunningTranslation) return;
    const controller = new AbortController();
    let requestPending = false;
    const refreshRunningTranslations = () => {
      if (requestPending) return;
      requestPending = true;
      void refresh(controller.signal)
        .catch(() => undefined)
        .finally(() => {
          requestPending = false;
        });
    };
    const interval = window.setInterval(refreshRunningTranslations, 2_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [hasRunningTranslation, refresh, enabled]);

  useEffect(() => () => {
    for (const controller of actionControllersRef.current) controller.abort();
    actionControllersRef.current.clear();
  }, [episodeId]);

  const translate = useCallback(async (languageCode: string) => {
    if (!enabled || languageCode === sourceLanguage) return;
    const current = translations.find((item) => item.language_code === languageCode);
    if (!current || current.status === "RUNNING") return;
    const requestedEpisodeId = episodeId;
    const controller = new AbortController();
    let provider: string | null;
    try {
      actionControllersRef.current.add(controller);
      const authorized = ports.authorize(languageCode, controller.signal);
      provider = authorized instanceof Promise ? await authorized : authorized;
    } catch (error) {
      actionControllersRef.current.delete(controller);
      if (controller.signal.aborted || isAbortError(error) || activeEpisodeIdRef.current !== requestedEpisodeId) return;
      notifyError(error instanceof Error ? error.message : text("整集翻译失败", "Episode translation failed"));
      return;
    }
    if (!provider) {
      actionControllersRef.current.delete(controller);
      notifyError(text("请先在 Developer 设置中启用并选择大语言模型。", "Enable and select an LLM in Developer settings first."));
      return;
    }
    if (controller.signal.aborted || activeEpisodeIdRef.current !== requestedEpisodeId) {
      actionControllersRef.current.delete(controller);
      return;
    }
    setTranslations((items) => replaceTranslationRun(items, { ...current, status: "RUNNING", error_message: null }));
    try {
      const completed = await ports.translate(requestedEpisodeId, languageCode, provider, controller.signal);
      if (controller.signal.aborted || activeEpisodeIdRef.current !== requestedEpisodeId) return;
      setTranslations((items) => replaceTranslationRun(items, completed));
      notify(text(`${completed.language_label} 翻译已完成，可点击“使用”查看。`, `${completed.language_label} translation is ready. Select Use to view it.`));
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error) || activeEpisodeIdRef.current !== requestedEpisodeId) return;
      const message = error instanceof Error ? error.message : text("整集翻译失败", "Episode translation failed");
      // A POST can lose its response after the provider completes. Reconcile
      // before showing a client-only failure so the user does not resubmit.
      try {
        const serverItems = await refresh(controller.signal);
        if (controller.signal.aborted || activeEpisodeIdRef.current !== requestedEpisodeId) return;
        const serverRun = serverItems.find((item) => item.language_code === languageCode);
        if (serverRun?.status === "SUCCEEDED" && serverRun.output && !serverRun.needs_retry) {
          notify(text(`${serverRun.language_label} 翻译已完成，可点击“使用”查看。`, `${serverRun.language_label} translation is ready. Select Use to view it.`));
          return;
        }
        if (serverRun?.status === "RUNNING") {
          notify(text("翻译仍在处理中，请稍候；不会重复扣额度。", "Translation is still running. Please wait; it will not be submitted again."));
          return;
        }
        const serverMessage = serverRun?.error_message || message;
        setTranslations((items) => replaceTranslationRun(items, { ...current, status: "FAILED", error_message: serverMessage }));
        notifyError(serverMessage);
      } catch (refreshError) {
        if (controller.signal.aborted || isAbortError(refreshError) || activeEpisodeIdRef.current !== requestedEpisodeId) return;
        setTranslations((items) => replaceTranslationRun(items, { ...current, status: "FAILED", error_message: message }));
        notifyError(message);
      }
    } finally {
      actionControllersRef.current.delete(controller);
    }
  }, [episodeId, notify, notifyError, ports, refresh, sourceLanguage, text, translations, enabled]);

  const useTranslation = useCallback((languageCode: string) => {
    hasEpisodePreferenceRef.current = true;
    const selected = translations.find((item) => item.language_code === languageCode);
    if (selected?.status !== "SUCCEEDED" || !selected.output) return;
    setActiveLanguageCode(languageCode);
    setDisplayMode("bilingual");
  }, [translations]);

  const hideTranslation = useCallback(() => {
    hasEpisodePreferenceRef.current = true;
    setActiveLanguageCode(null);
    setDisplayMode("hidden");
  }, []);

  const toggleTranslationOnly = useCallback(() => {
    setDisplayMode((current) => current === "translation_only" ? "bilingual" : "translation_only");
  }, []);

  return {
    activeLanguageCode,
    activeRun,
    activeTranslation,
    displayMode,
    effectiveDisplayMode,
    hideTranslation,
    sentenceTranslations,
    sourceLanguage,
    sourceLanguageLabel,
    targets,
    toggleTranslationOnly,
    translate,
    useTranslation,
  };
}

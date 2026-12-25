"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type Locale = "zh" | "en";
export type Theme = "light" | "dark" | "system";
export type ContentSize = "s" | "m" | "l" | "xl";

type LanguageContextValue = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  contentSize: ContentSize;
  setContentSize: (size: ContentSize) => void;
  text: (zh: string, en: string) => string;
};

const LanguageContext = createContext<LanguageContextValue | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>("zh");
  const [theme, setTheme] = useState<Theme>("system");
  const [contentSize, setContentSize] = useState<ContentSize>("m");
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);

  useEffect(() => {
    const saved = window.localStorage.getItem("shengzhi-locale");
    const savedTheme = window.localStorage.getItem("shengzhi-theme");
    const savedSize = window.localStorage.getItem("shengzhi-content-size");
    let cancelled = false;
    window.queueMicrotask(() => {
      if (cancelled) return;
      if (saved === "zh" || saved === "en") setLocale(saved);
      if (savedTheme === "light" || savedTheme === "dark" || savedTheme === "system") setTheme(savedTheme);
      if (savedSize === "s" || savedSize === "m" || savedSize === "l" || savedSize === "xl") setContentSize(savedSize);
      setPreferencesLoaded(true);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!preferencesLoaded) return;
    window.localStorage.setItem("shengzhi-locale", locale);
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale, preferencesLoaded]);

  useEffect(() => {
    if (!preferencesLoaded) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = () => {
      const resolved = theme === "system" ? (media.matches ? "dark" : "light") : theme;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };
    window.localStorage.setItem("shengzhi-theme", theme);
    applyTheme();
    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [preferencesLoaded, theme]);

  useEffect(() => {
    if (!preferencesLoaded) return;
    window.localStorage.setItem("shengzhi-content-size", contentSize);
    document.documentElement.dataset.contentSize = contentSize;
  }, [contentSize, preferencesLoaded]);

  const value = useMemo<LanguageContextValue>(() => ({
    locale,
    setLocale,
    theme,
    setTheme,
    contentSize,
    setContentSize,
    text: (zh, en) => locale === "zh" ? zh : en,
  }), [contentSize, locale, theme]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  const value = useContext(LanguageContext);
  if (!value) throw new Error("useLanguage must be used inside LanguageProvider");
  return value;
}

export const AUTO_TRANSLATION_KEY = "pnlab-auto-translation-language";
export const translationDisplayLanguages = ["disabled", "en", "zh-Hans", "zh-Hant", "ja", "ko"] as const;
export type TranslationDisplayLanguage = typeof translationDisplayLanguages[number];

export function parseTranslationDisplayLanguage(value: string | null): TranslationDisplayLanguage {
  return translationDisplayLanguages.includes(value as TranslationDisplayLanguage) ? value as TranslationDisplayLanguage : "disabled";
}

// A per-episode choice, including Hide, always wins over the global default.
// This only selects an existing output; it never schedules a translation.
export function automaticTranslationLanguage(
  preferred: string | null,
  hasEpisodePreference: boolean,
  runs: readonly { language_code: string; status: string; output?: unknown }[],
): string | null {
  const language = parseTranslationDisplayLanguage(preferred);
  if (hasEpisodePreference || language === "disabled") return null;
  return runs.some(run => run.language_code === language && run.status === "SUCCEEDED" && run.output) ? language : null;
}

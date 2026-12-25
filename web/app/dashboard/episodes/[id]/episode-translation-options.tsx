"use client";

import { useState } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { LibrarySelect } from "../../../../components/LibrarySelect";
import accessStyles from "../../../../features/accounts/locked-action.module.css";
import type { EpisodeTranslateDialogProps } from "./episode-translate-dialog";
import styles from "./episode-translation-options.module.css";

type Props = Omit<EpisodeTranslateDialogProps, "state" | "episodeTitle">;

export function EpisodeTranslationOptions({ translations, sourceLanguageLabel, activeLanguageCode, displayMode, savedOnly = false, text, onClose, onTranslate, onUse, onToggleHidden, onToggleTranslationOnly, onRequestSignIn }: Props) {
  const [chosen, setChosen] = useState("");
  const available = translations.filter(run => run.status === "SUCCEEDED" && run.output && !run.needs_retry);
  const missing = translations.filter(run => !available.includes(run));
  const selected = missing.find(run => run.language_code === chosen);
  const running = translations.some(run => run.status === "RUNNING");
  const original = !activeLanguageCode || displayMode === "hidden";
  return <div className={styles.translationOptions}>
    <h3>{text("可用翻译", "Available translations")}</h3>
    <div className={styles.availableTranslations}>
      <button className={`episode-translate-language ${styles.availableRow}${original ? " is-active" : ""}`} type="button" aria-pressed={original} onClick={onToggleHidden}>
        <span>{text(`原文（${sourceLanguageLabel.zh}）`, `Original (${sourceLanguageLabel.en})`)}</span>
        {original && <span className="episode-translate-status is-active">{text("使用中", "Active")}</span>}
      </button>
      {available.map(run => {
        const active = !original && activeLanguageCode === run.language_code;
        return <button key={run.language_code} className={`episode-translate-language ${styles.availableRow}${active ? " is-active" : ""}`} type="button" aria-pressed={active} onClick={() => onUse(run.language_code)}>
          <span className="episode-translate-language-label">{run.language_label}</span>
          <span className="episode-translate-language-meta">{active
            ? <span className="episode-translate-status is-active">{text("使用中", "Active")}</span>
            : <><span className="episode-translate-status is-ready"><AppIcon name="square-check-big" size={14} />{text("已完成", "Ready")}</span><span>{text("使用", "Use")}</span></>}</span>
        </button>;
      })}
    </div>
    <button className={`episode-translate-only ${styles.translationOnly}${displayMode === "translation_only" ? " is-active" : ""}`} type="button" disabled={original} onClick={onToggleTranslationOnly}>
      <span aria-hidden="true"><AppIcon name="check" size={13} /></span>{text("仅显示翻译", "Show Translation Only")}
    </button>
    {!savedOnly && <section className={styles.addTranslation}>
      <h3>{text("添加翻译", "Add translation")}</h3>
      <div className={styles.translationPickerRow}>
        <LibrarySelect className={styles.languagePicker} variant="settings" leadingIcon="languages" label={text("选择语言", "Select a language")} value={selected ? chosen : ""}
          options={[{ value: "", label: text("选择语言", "Select a language") }, ...missing.map(run => ({ value: run.language_code, label: `${run.language_label}${run.needs_retry ? text("（重新翻译）", " (retry)") : ""}` }))]}
          onChange={setChosen} />
        <button className={`${styles.translateAction} ${accessStyles.accessLockedAction}`} type="button" disabled={!selected || running} aria-busy={running} onClick={() => { if (!selected) return; if (onRequestSignIn) onRequestSignIn(); else onTranslate(selected.language_code); }}>
          {text("翻译", "Translate")}{selected && onRequestSignIn && <AppIcon name="lock" className={accessStyles.accessLockIndicator} label={text("登录后使用", "Sign in required")} />}
        </button>
      </div>
      {running && <p className={styles.translationFeedback} role="status">{text("正在翻译，可以安全关闭窗口。", "Translating. You can safely close this dialog.")}</p>}
      {selected?.status === "FAILED" && <p className={styles.translationFeedback} role="status">{selected.error_message || text("上次翻译失败，可以重试。", "The previous translation failed. You can retry.")}</p>}
    </section>}
    <footer className={styles.translationFooter}><button className="episode-translate-close" type="button" onClick={onClose}>{text("关闭", "Close")}</button></footer>
  </div>;
}

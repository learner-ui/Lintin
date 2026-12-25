"use client";

import type { FormEvent } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import styles from "./ask-query-motion.module.css";

type AskComposerProps = {
  question: string;
  loading: boolean;
  onChange: (value: string) => void;
  onSubmit: (event?: FormEvent) => void;
  onStop: () => void;
};

export function AskComposer({ question, loading, onChange, onSubmit }: AskComposerProps) {
  const { text } = useLanguage();

  return (
    <form className="ask-composer" onSubmit={onSubmit}>
      <input maxLength={500} value={question} readOnly={loading} onChange={(event) => onChange(event.target.value)} placeholder={text("提出一个问题", "Ask a question")} aria-label={text("提出一个问题", "Ask a question")} />
      <button type="submit" className="ask-send-button" disabled={loading || question.trim().length < 2} aria-busy={loading} aria-label={text("提问", "Ask")}>
        {loading ? <span className={styles.spinner} aria-hidden="true" /> : <AppIcon name="ask" size={16} />}<span>{text("提问", "Ask")}</span>
      </button>
    </form>
  );
}

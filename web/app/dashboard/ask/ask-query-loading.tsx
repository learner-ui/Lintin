"use client";

import { AppIcon } from "../../../components/AppIcon";
import { ProcessingOrbit } from "../../../components/ProcessingOrbit";
import { useLanguage } from "../../../components/LanguageProvider";
import styles from "./ask-query-motion.module.css";

export function AskQueryLoading({ question, onStop }: { question: string; onStop: () => void }) {
  const { text } = useLanguage();
  return <article className={`ask-answer-document ask-query-loading ${styles.loading}`} role="status" aria-label={text("正在查找来源", "Finding sources")}>
    <header className="ask-answer-document-header">
      <div className="ask-answer-question"><AppIcon name="ask-question" size={30} /><h1>{question}</h1></div>
      <button type="button" className="ask-answer-share ask-query-stop" onClick={onStop} aria-label={text("停止等待", "Stop waiting")}><AppIcon name="x" size={16} /></button>
    </header>
    <div className="ask-answer-divider" />
    <section className={styles.answer}>
      <ProcessingOrbit className={styles.aiSpinner} />
      <h2><AppIcon name="ask" size={20} />{text("回答", "Answer")}</h2>
      <div className={styles.lines} aria-hidden="true">{Array.from({ length: 4 }, (_, index) => <i key={index} />)}</div>
    </section>
  </article>;
}

"use client";

import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import type { SummaryPreview } from "./episode-types";
import styles from "./episode-summary-preview.module.css";

type Props = {
  preview: SummaryPreview;
  onClear: () => void;
};

export function EpisodeSummaryPreview({ preview, onClear }: Props) {
  const { text } = useLanguage();
  return (
    <aside className={styles.panel} data-testid="summary-preview" aria-label={text("候选摘要预览", "Candidate summary preview")}>
      <div className={styles.heading}>
        <div>
          <span className={styles.eyebrow}>{text("候选版本", "Candidate")}</span>
          <strong>{text("摘要预览", "Summary preview")}</strong>
        </div>
        <button type="button" className={styles.close} onClick={onClear} aria-label={text("关闭候选摘要", "Dismiss candidate summary")} title={text("关闭候选摘要", "Dismiss candidate summary")}>
          <AppIcon name="x" size={16} />
        </button>
      </div>
      <p className={styles.copy}>{preview.output.summary}</p>
      <div className={styles.meta}>
        <span>{preview.summary_mode}</span>
        <span>{preview.prompt_versions.render}</span>
      </div>
    </aside>
  );
}

"use client";

import { useEffect, useState } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { api } from "../../../../lib/api";
import { AskResultView } from "../../ask/ask-result-view";
import { isGuideAnswer, type AIRunDetail } from "../../ask/ask-types";

type EpisodeImageResponse = { episode?: { podcast_image_url?: string | null } };

export default function AnswerWorkspace({ runId }: { runId: string }) {
  const { text } = useLanguage();
  const [run, setRun] = useState<AIRunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    api<AIRunDetail>(`/api/ai/runs/${encodeURIComponent(runId)}`, { signal: controller.signal })
      .then((item) => {
        if (!active) return;
        if (item.task !== "ask") throw new Error(text("这不是一条问答记录。", "This is not a question-answer run."));
        setRun(item);
        const missingImageEpisodeIds = [...new Set(item.citations
          .filter((citation) => !citation.podcast_image_url && citation.episode_id != null)
          .map((citation) => citation.episode_id as number))];
        if (missingImageEpisodeIds.length) {
          void Promise.all(missingImageEpisodeIds.map(async (episodeId) => {
            const detail = await api<EpisodeImageResponse>(`/api/episodes/${episodeId}`, { signal: controller.signal });
            return [episodeId, detail.episode?.podcast_image_url || null] as const;
          })).then((entries) => {
            if (!active) return;
            const imageByEpisode = new Map(entries);
            setRun((current) => current?.id === item.id ? {
              ...current,
              citations: current.citations.map((citation) => ({
                ...citation,
                podcast_image_url: citation.podcast_image_url || (citation.episode_id != null ? imageByEpisode.get(citation.episode_id) : null) || null,
              })),
            } : current);
          }).catch(() => {
            // The source card keeps its local fallback when an older run cannot be enriched.
          });
        }
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : text("无法读取这条回答。", "This answer could not be loaded."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; controller.abort(); };
  }, [runId, text]);

  const answer = run?.status === "SUCCEEDED" && typeof run.output === "string" && run.question
    ? { question: run.question, copy: run.output, citations: run.citations || [] }
    : null;

  return (
    <main className="ask-answer-stage">
      {loading ? <div className="ask-answer-status" role="status"><span className="ask-answer-status-spinner" />{text("正在读取回答…", "Loading answer…")}</div> : null}
      {error ? <div className="ask-answer-status is-error" role="alert"><AppIcon name="info" size={16} />{error}</div> : null}
      {!loading && !error && run?.status !== "SUCCEEDED" ? <div className="ask-answer-status is-error" role="alert"><AppIcon name="info" size={16} />{run?.error_message || text("这条回答没有成功完成。", "This answer did not complete successfully.")}</div> : null}
      {!loading && !error && run?.status === "SUCCEEDED" && !answer ? <div className="ask-answer-status is-error" role="alert"><AppIcon name="info" size={16} />{text("这条记录没有可回放的回答内容。", "This run has no replayable answer output.")}</div> : null}
      {answer ? <AskResultView
        question={answer.question}
        answer={answer.copy}
        citations={answer.citations}
        runId={runId}
        guide={isGuideAnswer(null, run?.prompt_version)}
      /> : null}
    </main>
  );
}

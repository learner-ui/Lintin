"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ActionNotice } from "../../../components/ActionNotice";
import { useLanguage } from "../../../components/LanguageProvider";
import { usePlayerControl } from "../../../components/PlayerProvider";
import { loadSearchPreview } from "../../../lib/content-search";
import { SearchResultPreview, type SearchPreviewTarget } from "../search/search-result-preview";
import { AskAnswerDocument } from "./ask-answer-document";
import { guideEpisodeHref } from "./ask-guide-episodes";
import { AskSourceDialog } from "./ask-source-dialog";
import { isGuideEpisode, type AskSource, type Citation } from "./ask-types";
import { startAskQuery } from "./ask-query-session";

export function AskResultView({ question, answer, citations, runId, guide = false }: {
  question: string;
  answer: string;
  citations: AskSource[];
  runId: string | null;
  guide?: boolean;
}) {
  const { text } = useLanguage();
  const router = useRouter();
  const player = usePlayerControl();
  const askingRelated = useRef(false);
  const [selectedSource, setSelectedSource] = useState<Citation | null>(null);
  // A guide citation is an episode, not a quote: show its notes like the search preview.
  const [episodePreview, setEpisodePreview] = useState<{ target: SearchPreviewTarget; trigger: HTMLElement | null } | null>(null);
  const closeEpisodePreview = useCallback(() => setEpisodePreview(null), []);
  const plainText = useCallback((value: string) => value, []);
  const [notice, setNotice] = useState("");
  const [noticeSequence, setNoticeSequence] = useState(0);
  const [noticeSuccess, setNoticeSuccess] = useState(false);
  const closeSource = useCallback(() => setSelectedSource(null), []);

  useEffect(() => {
    askingRelated.current = false;
  }, [question]);

  function notify(message: string, success = false) {
    setNotice(message);
    setNoticeSuccess(success);
    setNoticeSequence((value) => value + 1);
  }

  async function shareAnswer() {
    if (!runId) {
      notify(text("这条回答尚未保存，暂时无法分享。", "This answer has not been saved yet."));
      return;
    }
    const url = `${window.location.origin}/dashboard/answer/${encodeURIComponent(runId)}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: question, url });
        return;
      } catch (reason) {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      notify(text("回答链接已复制。", "Answer link copied."), true);
    } catch {
      notify(text("无法复制回答链接。", "Could not copy the answer link."));
    }
  }

  function playSource(source: Citation) {
    player.playEpisode({
      id: source.episode_id,
      title: source.episode_title,
      podcastTitle: source.podcast_title,
      imageUrl: source.podcast_image_url || undefined,
    }, source.start_seconds);
    closeSource();
  }

  function askRelated(nextQuestion: string) {
    if (askingRelated.current) return;
    askingRelated.current = true;
    startAskQuery(nextQuestion, null);
    router.push(`/dashboard/ask/q?q=${encodeURIComponent(nextQuestion)}`);
  }

  return <>
    <AskAnswerDocument
      question={question}
      answer={answer}
      citations={citations}
      variant={guide ? "guide" : "transcript"}
      onOpenSource={(source) => {
        if (!isGuideEpisode(source)) { setSelectedSource(source); return; }
        setEpisodePreview({
          trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
          target: {
            kind: "episode", title: source.episode_title, subtitle: source.podcast_title, imageUrl: source.podcast_image_url,
            href: guideEpisodeHref(source), description: source.text, localId: source.episode_id,
          },
        });
      }}
      onShare={() => void shareAnswer()}
      onAskRelated={askRelated}
    />
    {selectedSource ? <AskSourceDialog
      source={selectedSource}
      onClose={closeSource}
      onPlay={playSource}
    /> : null}
    {episodePreview ? <SearchResultPreview target={episodePreview.target} returnFocus={episodePreview.trigger} highlight={plainText} loadPreview={loadSearchPreview} onClose={closeEpisodePreview} text={text} /> : null}
    <ActionNotice message={notice} sequence={noticeSequence} success={noticeSuccess} />
  </>;
}

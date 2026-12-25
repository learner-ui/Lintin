"use client";

import {
  Fragment,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ActionNotice } from "../../../../components/ActionNotice";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { timeLabel } from "../../../../../packages/podcast-domain/src/time-label";
import type { AskAnswer, Citation } from "../../ask/ask-types";
import { useTimedPresence } from "../../../../components/use-timed-presence";
import { canSubmitEpisodeQuestion } from "./episode-chat-follow-ups";
import { episodeAnswerBlocks } from "./episode-chat-answer-format";
import { useEpisodeChat, type EpisodeChatPorts } from "./use-episode-chat";

type EpisodeChatProps = {
  episodeId: number;
  episodeTitle: string;
  providerId: number | null;
  ports?: EpisodeChatPorts;
  acquireKeyboard?: () => { ready: Promise<void>; release(): void };
  onLocate: (seconds: number) => void;
};

function focusableElements(container: HTMLElement | null) {
  return Array.from(container?.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  ) || []).filter((element) => element.getClientRects().length > 0);
}

function trapFocus(event: KeyboardEvent, container: HTMLElement | null) {
  if (event.key !== "Tab") return;
  const focusable = focusableElements(container);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable.at(-1) || first;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

function answerParts(answer: string, citations: Citation[], onLocate: (seconds: number) => void) {
  const parts: ReactNode[] = [];
  const pattern = /(\[(\d+)(?:\s*[-–,，]\s*\d+)*\](?:[\s,，]*\[\d+(?:\s*[-–,，]\s*\d+)*\])*|\*\*([^*]+)\*\*)/g;
  let cursor = 0;
  for (const match of answer.matchAll(pattern)) {
    if (match.index > cursor) parts.push(answer.slice(cursor, match.index));
    const number = match[2] ? (match[1].match(/\d+/g) || []).map(Number).find((value) => citations[value - 1]) || 0 : 0;
    const citation = number ? citations[number - 1] : undefined;
    parts.push(citation ? (
      <button
        className="episode-chat-citation"
        type="button"
        key={`${match.index}-${number}`}
        data-time={Math.round(citation.start_seconds)}
        title={citation.text}
        aria-label={`来源 ${number}，跳转到 ${timeLabel(citation.start_seconds)}`}
        onClick={() => onLocate(citation.start_seconds)}
      >
        {timeLabel(citation.start_seconds).padStart(5, "0")}
      </button>
    ) : match[3] ? <strong key={`${match.index}-strong`}>{match[3]}</strong> : null);
    cursor = (match.index || 0) + match[0].length;
  }
  if (cursor < answer.length) parts.push(answer.slice(cursor));
  return parts;
}

function EpisodeChatAnswer({ result, onLocate }: { result: AskAnswer; onLocate: (seconds: number) => void }) {
  const blocks = episodeAnswerBlocks(result.answer);
  return (
    <div className="episode-chat-answer-copy">
      {blocks.map((block, index) => {
        if (block.kind === "divider") return <hr key={`divider-${index}`} />;
        if (block.kind === "follow-ups") {
          return <p className="episode-chat-follow-ups" key={`follow-ups-${index}`}>
            <strong>{block.heading}</strong>
            {block.items.map((item, itemIndex) => <Fragment key={itemIndex}><br />{answerParts(item, result.citations, onLocate)}</Fragment>)}
          </p>;
        }
        if (block.kind === "heading") {
          const copy = answerParts(block.text, result.citations, onLocate);
          return block.level <= 3
            ? <h3 key={`heading-${index}`}>{copy}</h3>
            : <h4 key={`heading-${index}`}>{copy}</h4>;
        }
        if (block.kind === "unordered" || block.kind === "ordered") {
          const List = block.kind === "ordered" ? "ol" : "ul";
          return <List key={`${block.kind}-${index}`}>{block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{answerParts(item, result.citations, onLocate)}</li>
          ))}</List>;
        }
        if (block.kind === "paragraph") {
          return <p key={`paragraph-${index}`}>{answerParts(block.text, result.citations, onLocate)}</p>;
        }
        return null;
      })}
    </div>
  );
}

export function EpisodeChat({ episodeId, episodeTitle, providerId, onLocate, ports, acquireKeyboard }: EpisodeChatProps) {
  const { text } = useLanguage();
  const { state, isMounted, isOpen, open, close } = useTimedPresence(150);
  const { ready, historyError, question, setQuestion, messages, loading, failedQuestion, error, ask, stop, clear } = useEpisodeChat(episodeId, providerId, ports);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState({ message: "", sequence: 0, success: false });
  const noticeIntentRef = useRef(0);
  const clearingRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const conversationRef = useRef<HTMLDivElement>(null);
  const clearTriggerRef = useRef<HTMLButtonElement>(null);
  const clearCancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const followingRef = useRef(true);

  const hasConversation = messages.length > 0 || loading || Boolean(error);

  useEffect(() => () => { noticeIntentRef.current += 1; }, []);

  const closePanel = useCallback((restoreFocus = true) => {
    setClearConfirmOpen(false);
    close();
    if (restoreFocus) window.setTimeout(() => triggerRef.current?.focus({ preventScroll: true }), 150);
  }, [close]);

  const locateAnswer = useCallback((seconds: number) => {
    if (window.matchMedia("(max-width: 1023px)").matches) closePanel(false);
    onLocate(seconds);
  }, [closePanel, onLocate]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const compact = window.matchMedia("(max-width: 1023px)").matches;
    const keyboard = compact ? acquireKeyboard?.() : undefined;
    const focusTimer = window.setTimeout(() => {
      const focus = () => { if (active) inputRef.current?.focus({ preventScroll: true }); };
      if (keyboard) void keyboard.ready.then(focus);
      else focus();
    }, 150);
    const body = document.body;
    const scrollY = window.scrollY;
    const previous = { overflow: body.style.overflow, position: body.style.position,
      top: body.style.top, width: body.style.width };
    // overflow:hidden alone does not prevent WKWebView from panning the document
    // when its bottom composer receives focus. Freeze the background at its
    // current reading position; the dialog retains its own scrollable body.
    if (compact) Object.assign(body.style, { overflow: "hidden", position: "fixed", top: `-${scrollY}px`, width: "100%" });
    return () => {
      active = false;
      window.clearTimeout(focusTimer);
      keyboard?.release();
      if (compact) {
        Object.assign(body.style, previous);
        window.scrollTo({ top: scrollY, behavior: "instant" });
      }
    };
  }, [acquireKeyboard, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest("dialog[open]")) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        if (clearConfirmOpen) {
          setClearConfirmOpen(false);
          window.requestAnimationFrame(() => clearTriggerRef.current?.focus({ preventScroll: true }));
        } else {
          closePanel();
        }
        return;
      }
      trapFocus(event, clearConfirmOpen ? confirmRef.current : panelRef.current);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [clearConfirmOpen, closePanel, isOpen]);

  useEffect(() => {
    if (!clearConfirmOpen) return;
    const frame = window.requestAnimationFrame(() => clearCancelRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [clearConfirmOpen]);

  useEffect(() => {
    if (!isOpen || !hasConversation) return;
    const frame = window.requestAnimationFrame(() => {
      const conversation = conversationRef.current;
      if (conversation && followingRef.current) conversation.scrollTop = conversation.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hasConversation, isOpen, loading, messages]);

  useEffect(() => {
    if (!isMounted) return;
    const panel = panelRef.current;
    const footer = footerRef.current;
    if (!panel || !footer) return;
    const updateViewport = () => {
      const viewport = window.visualViewport;
      panel.style.setProperty("--chat-visible-height", `${viewport?.height ?? window.innerHeight}px`);
      panel.style.setProperty("--chat-keyboard-height", `${Math.max(0, window.innerHeight - (viewport?.height ?? window.innerHeight) - (viewport?.offsetTop ?? 0))}px`);
    };
    // ResizeObserver already supplies the laid-out border box. Reading its rect
    // again while the keyboard animates forces another layout; unrelated
    // viewport writes then invalidate the long conversation on every frame.
    let footerHeight = -1;
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize[0]?.blockSize ?? footer.offsetHeight;
      if (height === footerHeight) return;
      footerHeight = height;
      panel.style.setProperty("--chat-footer-height", `${height}px`);
    });
    observer.observe(footer, { box: "border-box" });
    window.visualViewport?.addEventListener("resize", updateViewport);
    window.visualViewport?.addEventListener("scroll", updateViewport);
    updateViewport();
    return () => {
      observer.disconnect();
      window.visualViewport?.removeEventListener("resize", updateViewport);
      window.visualViewport?.removeEventListener("scroll", updateViewport);
    };
  }, [isMounted]);

  useEffect(() => {
    const composer = inputRef.current;
    if (!composer) return;
    composer.style.height = "auto";
    const nextHeight = Math.min(composer.scrollHeight, 112);
    composer.style.height = `${nextHeight}px`;
    composer.style.overflowY = composer.scrollHeight > 112 ? "auto" : "hidden";
  }, [question]);

  function submit(event: FormEvent) {
    event.preventDefault();
    followingRef.current = true;
    void ask(question);
  }

  function resizeComposer(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      followingRef.current = true;
      void ask(question);
    }
  }

  async function clearConversation() {
    if (clearingRef.current) return;
    const intent = ++noticeIntentRef.current;
    clearingRef.current = true;
    setClearing(true);
    try { await clear(); } catch { return; } finally { clearingRef.current = false; setClearing(false); }
    if (intent === noticeIntentRef.current) {
      setNotice({ message: text("聊天记录已清空", "Chat history cleared"), sequence: intent, success: true });
    }
    followingRef.current = true;
    setClearConfirmOpen(false);
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }

  async function copyAnswer(answer: string) {
    const intent = ++noticeIntentRef.current;
    try {
      await navigator.clipboard.writeText(answer);
      if (intent === noticeIntentRef.current) {
        setNotice({ message: text("已复制到剪贴板", "Copied to clipboard"), sequence: intent, success: true });
      }
    } catch {
      if (intent === noticeIntentRef.current) {
        setNotice({ message: text("复制失败，请手动选择回答文字", "Could not copy. Please select the answer text."), sequence: intent, success: false });
      }
    }
  }

  return (
    <>
      <ActionNotice {...notice} />
      {isMounted ? (
        <div className="episode-chat-layer" data-state={state} aria-hidden={!isOpen}>
          <button
            className="episode-chat-backdrop"
            type="button"
            tabIndex={-1}
            aria-label={text("关闭本集问答", "Close episode chat")}
            onClick={() => closePanel()}
          />
          <section
            id="episode-chat-panel"
            ref={panelRef}
            className={hasConversation ? "episode-chat-panel has-conversation" : "episode-chat-panel"}
            data-state={state}
            role="dialog"
            aria-modal="true"
            aria-labelledby="episode-chat-heading"
            aria-describedby="episode-chat-subtitle"
          >
            <header className="episode-chat-header">
              <h2 id="episode-chat-heading"><AppIcon name="bot" size={18} />{text("与本集对话", "Chat with Episode")}</h2>
              <p id="episode-chat-subtitle">{episodeTitle}</p>
              <button type="button" onClick={() => closePanel()} aria-label={text("关闭本集问答", "Close episode chat")}><AppIcon name="x" size={16} /></button>
            </header>

            <div ref={conversationRef} className="episode-chat-body" aria-live="polite" aria-busy={loading} onScroll={(event) => {
              const element = event.currentTarget;
              followingRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 64;
            }}>
              {!ready && !historyError ? <div className="episode-chat-history-loading" role="status" aria-label={text("加载聊天记录", "Loading chat history")}><i /></div> : historyError ? <div role="alert" className="episode-chat-error">{historyError}</div> : !hasConversation ? <div className="episode-chat-welcome">
                <strong>{text("开始与本集对话", "Start Chatting with Episode")}</strong>
                <p>{text("你可以询问这一期播客中的任何问题，我会只根据节目内容回答。", "Ask any questions about this podcast episode, and I'll answer based on the content.")}</p>
              </div> : <div className="episode-chat-thread">
                {messages.map((message) => message.role === "user" ? (
                  <article className="episode-chat-message is-user" key={message.id}><p>{message.content}</p></article>
                ) : (
                  <article className="episode-chat-message is-assistant" key={message.id} data-incomplete={message.incomplete || undefined}>
                    <div className="episode-chat-answer-bubble"><EpisodeChatAnswer result={message.result} onLocate={locateAnswer} /></div>
                    <button className="episode-chat-copy" type="button" onClick={() => void copyAnswer(message.result.answer)} aria-label={text("复制回答", "Copy answer")}><AppIcon name="copy" size={15} /></button>
                  </article>
                ))}
                {loading && messages.at(-1)?.role !== "assistant" ? <div className="episode-chat-thinking" role="status"><i /><span>{text("思考中…", "Thinking...")}</span></div> : null}
                {error ? <div className="episode-chat-error" role="alert">
                  <p><strong>{text("抱歉，出现了问题：", "Sorry, something went wrong:")}</strong><span>{error}</span></p>
                  <button type="button" onClick={() => void ask(failedQuestion, { appendUser: false })}>{text("重试", "Retry")}</button>
                </div> : null}
              </div>}
            </div>

            <footer ref={footerRef} className="episode-chat-footer">
              {hasConversation ? <button
                ref={clearTriggerRef}
                className="episode-chat-clear"
                type="button"
                disabled={loading || messages.length === 0}
                aria-label={text("清空聊天记录", "Clear chat history")}
                onClick={() => setClearConfirmOpen(true)}
              ><AppIcon name="trash" size={15} /></button> : null}
              <div className="episode-chat-composer-shell">
                <form onSubmit={submit}>
                  <textarea
                    ref={inputRef}
                    rows={1}
                    maxLength={500}
                    value={question}
                    disabled={loading || !ready || Boolean(historyError)}
                    onChange={(event) => setQuestion(event.target.value)}
                    onKeyDown={resizeComposer}
                    placeholder={text("输入你的问题（每次提问消耗 1 积分）…", "Type your question (1 credit per question)...")}
                    aria-label={text("输入你的问题（每次提问消耗 1 积分）", "Type your question (1 credit per question)")}
                  />
                  {loading ? <button className="episode-chat-stop" type="button" onClick={stop} aria-label={text("停止回复", "Stop response")}><AppIcon name="circle-slash" size={17} /></button> : null}
                  <button className="episode-chat-send" type="submit" disabled={loading || !ready || Boolean(historyError) || !canSubmitEpisodeQuestion(question, messages)} aria-label={text("发送问题", "Send question")} title={text("发送问题（消耗 1 积分）", "Send question (costs 1 credit)")}><AppIcon name="send-horizontal" size={16} /></button>
                </form>
              </div>
            </footer>
          </section>

          {clearConfirmOpen ? <div className="episode-chat-confirm-backdrop" role="presentation">
            <section ref={confirmRef} className="episode-chat-confirm" role="alertdialog" aria-modal="true" aria-labelledby="episode-chat-clear-title" aria-describedby="episode-chat-clear-description">
              <h2 id="episode-chat-clear-title">{text("清空聊天记录", "Clear Chat History")}</h2>
              <p id="episode-chat-clear-description">{text("这将永久删除本集的所有聊天消息，且无法撤销。", "This will permanently delete all chat messages for this episode. This cannot be undone.")}</p>
              <div><button className="danger" type="button" disabled={clearing} onClick={clearConversation}>{text("清空", "Clear")}</button><button ref={clearCancelRef} type="button" onClick={() => { setClearConfirmOpen(false); window.requestAnimationFrame(() => clearTriggerRef.current?.focus({ preventScroll: true })); }}>{text("取消", "Cancel")}</button></div>
            </section>
          </div> : null}
        </div>
      ) : null}

      <button
        ref={triggerRef}
        className="episode-ask-fab"
        type="button"
        aria-expanded={isOpen}
        aria-controls="episode-chat-panel"
        aria-label={isOpen ? text("关闭本集问答", "Close episode chat") : text("打开本集问答", "Open episode chat")}
        title={isOpen ? text("关闭本集问答", "Close episode chat") : text("打开本集问答", "Open episode chat")}
        onClick={() => { if (isOpen) closePanel(false); else open(); }}
      >
        <AppIcon name={isOpen ? "x" : "bot"} size={16} />
      </button>
    </>
  );
}

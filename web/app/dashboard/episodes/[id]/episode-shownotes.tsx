"use client";

import { createElement, Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { safeShownotesHref, safeShownotesImageSrc, sanitizeShownotesToFragment } from "./shownotes-sanitize";
import { structureShownotesFragment } from "./shownotes-structure";
import { shownotesTimestamps } from "./shownotes-timestamps";
import "./episode-shownotes.css";

type EpisodeShownotesProps = {
  title: string;
  description?: string | null;
  descriptionHtml?: string | null;
  plainText?: boolean;
  duration?: number;
  seek?: (seconds: number) => void;
  text: (zh: string, en: string) => string;
};

const BLOCK_OR_BREAK_TAGS = new Set([
  "p",
  "div",
  "li",
  "ul",
  "ol",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "br",
  "hr",
]);

const EXCLUDED_TIMESTAMP_TAGS = new Set(["a", "button", "code", "pre", "script", "style"]);

const SIMPLE_CONTAINER_TAGS = new Set([
  "blockquote",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "ol",
  "p",
  "strong",
  "ul",
]);

type TimestampRenderContext = {
  duration?: number;
  canSeek: boolean;
  onSeek: (seconds: number) => void;
};

function ShownotesImage({ src, alt }: { src: string; alt: string }) {
  const [unavailable, setUnavailable] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const image = imgRef.current;
    if (image && image.complete && image.naturalWidth === 0) {
      setUnavailable(true);
    }
  }, [src]);

  // Source feeds rarely include intrinsic dimensions. Start all Shownotes images
  // eagerly so late lazy-load growth cannot move the scroll end after reading.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={imgRef}
      src={src}
      alt={alt}
      loading="eager"
      decoding="async"
      referrerPolicy="no-referrer"
      hidden={unavailable}
      className={unavailable ? "shownotes-image-unavailable" : undefined}
      aria-hidden={unavailable ? true : undefined}
      onError={() => setUnavailable(true)}
    />
  );
}

function preserveTimestampKeyActivation(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === "Enter" || event.key === " ") {
    // The global player suppresses leftover pointer focus. Chapter controls
    // explicitly own native Enter/Space activation, without double seeking.
    event.stopPropagation();
  }
}

function renderTimestampedText(value: string, ctx: TimestampRenderContext, keyPrefix: string): ReactNode {
  if (!ctx.canSeek || !value) return value;
  const matches = shownotesTimestamps(value, ctx.duration);
  if (matches.length === 0) return value;

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    if (match.start > cursor) {
      nodes.push(value.slice(cursor, match.start));
    }
    nodes.push(
      <button
        key={`${keyPrefix}-ts-${i}-${match.seconds}`}
        type="button"
        className="shownotes-timestamp"
        data-shownotes-seconds={String(match.seconds)}
        onClick={() => ctx.onSeek(match.seconds)}
        onKeyDown={preserveTimestampKeyActivation}
      >
        {match.label}
      </button>,
    );
    cursor = match.end;
  }
  if (cursor < value.length) {
    nodes.push(value.slice(cursor));
  }
  return nodes;
}

type MeasuredNode =
  | { kind: "text"; text: string; start: number; end: number }
  | { kind: "inline"; tag: string; children: MeasuredNode[]; start: number; end: number };

function measureInlineNodes(nodes: Node[], initialOffset = 0): { measured: MeasuredNode[]; text: string; endOffset: number } {
  const measured: MeasuredNode[] = [];
  const chunks: string[] = [];
  let offset = initialOffset;

  for (const node of nodes) {
    if (node.nodeType === 3) {
      const text = node.textContent ?? "";
      const start = offset;
      offset += text.length;
      chunks.push(text);
      measured.push({ kind: "text", text, start, end: offset });
      continue;
    }
    if (node.nodeType === 1) {
      const element = node as Element;
      const tag = element.localName.toLowerCase();
      const start = offset;
      const inner = measureInlineNodes(Array.from(element.childNodes), offset);
      offset = inner.endOffset;
      chunks.push(inner.text);
      measured.push({ kind: "inline", tag, children: inner.measured, start, end: offset });
    }
  }

  return { measured, text: chunks.join(""), endOffset: offset };
}

function sliceMeasuredNodes(
  nodes: MeasuredNode[],
  sliceStart: number,
  sliceEnd: number,
  keyPrefix: string,
): ReactNode[] {
  const result: ReactNode[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node.end <= sliceStart || node.start >= sliceEnd) continue;
    if (node.kind === "text") {
      const from = Math.max(0, sliceStart - node.start);
      const to = Math.min(node.text.length, sliceEnd - node.start);
      if (to > from) {
        result.push(node.text.slice(from, to));
      }
      continue;
    }
    const children = sliceMeasuredNodes(node.children, sliceStart, sliceEnd, `${keyPrefix}-${i}`);
    if (children.length === 0) continue;
    if (SIMPLE_CONTAINER_TAGS.has(node.tag)) {
      result.push(createElement(node.tag, { key: `${keyPrefix}-${i}-${node.tag}` }, ...children));
    } else {
      result.push(<Fragment key={`${keyPrefix}-${i}-frag`}>{children}</Fragment>);
    }
  }
  return result;
}

function isPureInlineTimestampNode(node: Node): boolean {
  if (node.nodeType === 3) return true;
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  const tag = element.localName.toLowerCase();
  if (tag === "img" || BLOCK_OR_BREAK_TAGS.has(tag) || EXCLUDED_TIMESTAMP_TAGS.has(tag)) {
    return false;
  }
  return Array.from(element.childNodes).every(isPureInlineTimestampNode);
}

function renderInlineRun(run: Node[], ctx: TimestampRenderContext, keyPrefix: string): ReactNode[] {
  if (!ctx.canSeek) {
    return run.map((node, index) => renderDomNode(node, ctx, `${keyPrefix}-n${index}`, false));
  }

  const { measured, text } = measureInlineNodes(run);
  const matches = shownotesTimestamps(text, ctx.duration);
  if (matches.length === 0) {
    return run.map((node, index) => renderDomNode(node, ctx, `${keyPrefix}-n${index}`, false));
  }

  const rendered: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    if (match.start > cursor) {
      rendered.push(...sliceMeasuredNodes(measured, cursor, match.start, `${keyPrefix}-pre${i}`));
    }
    const buttonChildren = sliceMeasuredNodes(measured, match.start, match.end, `${keyPrefix}-btn${i}`);
    rendered.push(
      <button
        key={`${keyPrefix}-ts-${i}-${match.seconds}`}
        type="button"
        className="shownotes-timestamp"
        data-shownotes-seconds={String(match.seconds)}
        onClick={() => ctx.onSeek(match.seconds)}
        onKeyDown={preserveTimestampKeyActivation}
      >
        {buttonChildren}
      </button>,
    );
    cursor = match.end;
  }
  if (cursor < text.length) {
    rendered.push(...sliceMeasuredNodes(measured, cursor, text.length, `${keyPrefix}-tail`));
  }
  return rendered;
}

function renderChildNodes(
  nodes: Node[],
  ctx: TimestampRenderContext,
  keyPrefix: string,
  insideExcluded: boolean,
): ReactNode[] {
  if (insideExcluded || !ctx.canSeek) {
    return nodes.map((node, index) => renderDomNode(node, ctx, `${keyPrefix}-${index}`, insideExcluded));
  }

  const result: ReactNode[] = [];
  let inlineRun: Node[] = [];
  let runIndex = 0;

  const flushRun = () => {
    if (inlineRun.length === 0) return;
    result.push(...renderInlineRun(inlineRun, ctx, `${keyPrefix}-r${runIndex}`));
    runIndex += 1;
    inlineRun = [];
  };

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (isPureInlineTimestampNode(node)) {
      inlineRun.push(node);
    } else {
      flushRun();
      result.push(renderDomNode(node, ctx, `${keyPrefix}-e${i}`, false));
    }
  }
  flushRun();
  return result;
}

function renderDomNode(
  node: Node,
  ctx: TimestampRenderContext,
  key: string,
  insideExcluded: boolean,
): ReactNode {
  if (node.nodeType === 3) {
    return node.textContent ?? "";
  }
  if (node.nodeType !== 1) return null;

  const element = node as Element;
  const tag = element.localName.toLowerCase();

  if (tag === "br") {
    return <br key={key} />;
  }

  if (tag === "img") {
    const src = safeShownotesImageSrc(element.getAttribute("src"));
    if (!src) return null;
    const alt = element.getAttribute("alt") ?? "";
    return <ShownotesImage key={`${key}-${src}`} src={src} alt={alt} />;
  }

  const childNodes = Array.from(element.childNodes);

  if (tag === "a") {
    const href = safeShownotesHref(element.getAttribute("href"));
    const children = renderChildNodes(childNodes, ctx, key, true);
    if (!href) {
      return <Fragment key={key}>{children}</Fragment>;
    }
    return (
      <a key={key} href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  }

  if (SIMPLE_CONTAINER_TAGS.has(tag)) {
    const children = renderChildNodes(childNodes, ctx, key, insideExcluded || EXCLUDED_TIMESTAMP_TAGS.has(tag));
    return createElement(tag, { key }, ...children);
  }

  return null;
}

export function renderShownotesHtmlToReact(
  descriptionHtml: string | null | undefined,
  options: { duration?: number; canSeek: boolean; onSeek: (seconds: number) => void; document?: Document },
): ReactNode[] | null {
  const sanitized = sanitizeShownotesToFragment(descriptionHtml, options.document);
  if (!sanitized) return null;
  structureShownotesFragment(sanitized.fragment, sanitized.document);
  return renderChildNodes(
    Array.from(sanitized.fragment.childNodes),
    { duration: options.duration, canSeek: options.canSeek, onSeek: options.onSeek },
    "sn",
    false,
  );
}

export function EpisodeShownotes({ title, description, descriptionHtml, plainText, duration, seek, text }: EpisodeShownotesProps) {
  const canSeek = Boolean(seek);

  const prose = useMemo(() => {
    const ctx: TimestampRenderContext = {
      duration,
      canSeek,
      onSeek: (seconds) => seek?.(seconds),
    };

    if (plainText && description) {
      return <div className="shownotes-prose shownotes-prose-plain">{renderTimestampedText(description, ctx, "plain")}</div>;
    }

    if (descriptionHtml) {
      const rendered = renderShownotesHtmlToReact(descriptionHtml, ctx);
      if (rendered) {
        return <div className="shownotes-prose">{rendered}</div>;
      }
    }

    if (description) {
      return <div className="shownotes-prose"><p>{renderTimestampedText(description, ctx, "desc")}</p></div>;
    }

    return null;
  }, [descriptionHtml, description, plainText, duration, canSeek, seek]);

  return <section className="shownotes" aria-labelledby="shownotes-title">
    <p className="shownotes-origin"><AppIcon name="info" size={16} />{text("节目说明来自播客原始发布内容，不由聆听生成。", "Show notes come from the podcast publisher and are not generated by Lintin.")}</p>
    <div className="shownotes-separator" aria-hidden="true" />
    <h2 id="shownotes-title">{title}</h2>
    {prose || <p className="shownotes-empty">{text("本集没有提供节目说明。", "No show notes were provided for this episode.")}</p>}
  </section>;
}

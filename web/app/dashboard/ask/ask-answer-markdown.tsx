"use client";

import { createContext, useContext, useMemo, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { visit } from "unist-util-visit";
import type { Root, RootContent } from "mdast";
import type { AskSource } from "./ask-types";

function numberedCitations(count: number) {
  return (tree: Root) => {
    visit(tree, "text", (node, index, parent) => {
      if (index == null || !parent || parent.type === "link" || parent.type === "linkReference") return;
      const pattern = /\[((?:\d+\s*,\s*)*\d+)\]/g;
      const parts: RootContent[] = [];
      let last = 0;
      for (const match of node.value.matchAll(pattern)) {
        const numbers = match[1].split(",").map((value) => Number(value.trim()));
        if (!numbers.every((number) => number >= 1 && number <= count)) continue;
        if (match.index > last) parts.push({ type: "text", value: node.value.slice(last, match.index) });
        for (const [offset, number] of numbers.entries()) {
          if (offset) parts.push({ type: "text", value: " " });
          parts.push({ type: "link", url: `citation:${number}`, children: [{ type: "text", value: String(number) }] });
        }
        last = match.index + match[0].length;
      }
      if (!parts.length) return;
      if (last < node.value.length) parts.push({ type: "text", value: node.value.slice(last) });
      parent.children.splice(index, 1, ...parts as typeof parent.children);
      return index + parts.length;
    });
  };
}

type CitationLinks = {
  citations: AskSource[];
  onOpenSource: (source: AskSource, number: number) => void;
  citationLabel?: (number: number) => number | undefined;
};

const CitationLinksContext = createContext<CitationLinks>({ citations: [], onOpenSource: () => undefined });

// Module-level so its identity survives re-renders: an inline component would remount every
// citation button whenever the page re-renders (opening a dialog), and focus could not return.
function MarkdownLink({ href, children, title }: ComponentPropsWithoutRef<"a">) {
  const { citations, onOpenSource, citationLabel } = useContext(CitationLinksContext);
  const match = /^citation:(\d+)$/.exec(href || "");
  if (match) {
    const number = Number(match[1]);
    const source = citations[number - 1];
    const label = citationLabel?.(number) ?? number;
    return source ? <button type="button" className="ask-citation-reference" onClick={() => onOpenSource(source, number)} aria-label={`打开来源 ${label}`}>{citationLabel ? label : children}</button> : <>{children}</>;
  }
  return <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>;
}

const MARKDOWN_COMPONENTS = { a: MarkdownLink };

function markdownUrl(url: string) {
  return url.startsWith("citation:") ? url : defaultUrlTransform(url);
}

export function AskAnswerMarkdown<S extends AskSource>({ answer, citations, onOpenSource, citationLabel }: {
  answer: string;
  citations: S[];
  onOpenSource: (source: S, number: number) => void;
  /** The number shown for a citation; defaults to its index in `citations`. */
  citationLabel?: (number: number) => number | undefined;
}) {
  const links = useMemo<CitationLinks>(() => ({
    citations,
    onOpenSource: onOpenSource as CitationLinks["onOpenSource"],
    citationLabel,
  }), [citations, onOpenSource, citationLabel]);
  return <CitationLinksContext.Provider value={links}>
    <ReactMarkdown
      remarkPlugins={[remarkGfm, () => numberedCitations(citations.length)]}
      urlTransform={markdownUrl}
      components={MARKDOWN_COMPONENTS}
    >{answer}</ReactMarkdown>
  </CitationLinksContext.Provider>;
}

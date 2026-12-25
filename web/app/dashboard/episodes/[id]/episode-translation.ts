import type {
  AIKnowledge,
  EpisodeTranslationDisplayMode,
  EpisodeTranslationOutput,
  MindmapNode,
} from "./episode-types";

type MindmapRoot = NonNullable<AIKnowledge["mindmap"]>;
type MindmapChild = string | MindmapNode;

/** Read the translated tree in the same chapter order as the source projection. */
export function translatedChapterEntries(
  source: AIKnowledge,
  translation?: EpisodeTranslationOutput | null,
): Array<{ title: string; preview: string; group?: string }> {
  if (!translation) return [];
  const chapters = (source.mindmap?.children || []).flatMap((node, index) => {
    const translated = translation.mindmap.children?.[index];
    return node.kind === "group"
      ? (node.children || []).map((_, childIndex) => ({
          node: translated?.children?.[childIndex], group: translated?.name,
        }))
      : [{ node: translated, group: undefined }];
  });
  return (source.outline || []).map((item, index) => {
    const chapter = chapters[index];
    const node = typeof chapter?.node === "object" ? chapter.node : undefined;
    const originalIndex = item.source_outline_index === null ? null : item.source_outline_index ?? index;
    const translatedOutline = originalIndex != null ? translation.outline[originalIndex] : undefined;
    const preview = translatedOutline?.preview;
    return {
      title: node?.name && node.name !== item.title ? node.name : translatedOutline?.title || node?.name || item.title,
      group: chapter?.group,
      preview: preview ?? (node?.children || []).map((child) => typeof child === "string" ? child : child.name).join("; "),
    };
  });
}

export function translatedKnowledge(
  source: AIKnowledge,
  translation: EpisodeTranslationOutput,
): AIKnowledge {
  return {
    summary: translation.summary,
    takeaways: translation.takeaways,
    outline: (source.outline || []).map((item, index) => ({
      ...item,
      title: translation.outline[index]?.title || item.title,
      preview: translation.outline[index]?.preview || item.preview,
    })),
    mindmap: translation.mindmap,
    keywords: (source.keywords || []).map((item, index) => ({
      ...item,
      keyword: translation.keywords[index]?.keyword || item.keyword,
      explanation: translation.keywords[index]?.explanation || item.explanation,
    })),
    highlights: (source.highlights || []).map((item, index) => ({
      ...item,
      text: translation.highlights[index]?.text || item.text,
      reason: translation.highlights[index]?.reason || item.reason,
    })),
    qa: (source.qa || []).map((item, index) => ({
      ...item,
      question: translation.qa[index]?.question || item.question,
      answer: translation.qa[index]?.answer || item.answer,
    })),
  };
}

export function translatedSentenceMap(translation?: EpisodeTranslationOutput | null) {
  return new Map((translation?.transcript || []).map((item) => [item.sentence_id, item.text]));
}

export function projectedMindmap(
  source: MindmapRoot,
  translated: MindmapRoot | undefined,
  mode: EpisodeTranslationDisplayMode,
): MindmapRoot {
  if (!translated || mode === "hidden") return source;
  return {
    name: projectedTranslationText(source.name || "", translated.name || "", mode),
    children: (source.children || []).map((child, index) => projectMindmapNode(
      child,
      translated.children?.[index],
      mode,
    )),
  };
}

function projectMindmapNode(
  source: MindmapNode,
  translated: MindmapNode | undefined,
  mode: EpisodeTranslationDisplayMode,
): MindmapNode {
  if (!translated) return source;
  return {
    ...source,
    name: projectedTranslationText(source.name, translated.name, mode),
    children: (source.children || []).map((child, index) => projectMindmapChild(
      child,
      translated.children?.[index],
      mode,
    )),
  };
}

function projectMindmapChild(
  source: MindmapChild,
  translated: MindmapChild | undefined,
  mode: EpisodeTranslationDisplayMode,
): MindmapChild {
  if (typeof source === "string") {
    const translatedText = typeof translated === "string" ? translated : "";
    return projectedTranslationText(source, translatedText, mode);
  }
  if (!translated || typeof translated === "string") return source;
  return projectMindmapNode(source, translated, mode);
}

export function projectedTranslationText(
  source: string,
  translated: string,
  mode: EpisodeTranslationDisplayMode,
) {
  if (mode === "translation_only") return translated || source;
  if (!translated || translated === source) return source;
  return `${source}\n${translated}`;
}

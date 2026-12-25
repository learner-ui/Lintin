import { Fragment, memo } from "react";
import { splitTranscriptDisplayText, transcriptDisplayText, type TranscriptDisplayLanguage } from "../../../../../lib/transcript-blocks";

type TranscriptTextProps = { value: string; compact: boolean; language?: TranscriptDisplayLanguage };

/** One canonical timed anchor may contain many visual paragraphs in old ASR data. */
function TranscriptTextContent({ value, compact, language }: TranscriptTextProps) {
  const paragraphs = splitTranscriptDisplayText(transcriptDisplayText(value), { language, compact });
  if (paragraphs.length === 1) return paragraphs[0];
  return paragraphs.map((paragraph, index) => <Fragment key={index}>
    {index > 0 ? <><br /><br /></> : null}
    <span data-transcript-fragment>{paragraph}</span>
  </Fragment>);
}

export const TranscriptText = memo(TranscriptTextContent);

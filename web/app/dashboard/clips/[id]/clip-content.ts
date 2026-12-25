type Sentence = { text: string; speaker?: string | null };

/** Some ASR sources separate Han characters as tokens. Normalize only prose display/export,
 * after detecting that pattern; canonical sentences and timing remain untouched. */
function readableClipText(text: string): string {
  if (!/\p{Script=Han}(?:[ \t]+\p{Script=Han}){2}/u.test(text)) return text;
  return text.replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '')
    .replace(/([，。！？；：、])[ \t]+(?=\p{Script=Han})/gu, '$1');
}

/** Preserve source paragraph and speaker boundaries without adding labels to the prose. */
export function clipContentParagraphs(sentences: readonly Sentence[], paragraphIds?: readonly (string | null)[]): string[] {
  const paragraphs: string[] = [];
  sentences.forEach((sentence, index) => {
    const text = readableClipText(sentence.text);
    const previous = sentences[index - 1];
    const sameParagraph = paragraphIds?.[index] === paragraphIds?.[index - 1];
    if (previous && previous.speaker === sentence.speaker && sameParagraph) {
      paragraphs[paragraphs.length - 1] += /^[\u3400-\u9fff]/u.test(text) ? text : ` ${text}`;
    } else paragraphs.push(text);
  });
  return paragraphs;
}

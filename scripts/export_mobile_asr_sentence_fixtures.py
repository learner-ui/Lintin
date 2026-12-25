"""Export synthetic sentence-boundary fixtures from the Web ASR normalizer."""

import json
from pathlib import Path

from podcast_news_lab.asr.contracts import CanonicalWord
from podcast_news_lab.asr.normalizer import sentence_segments_from_words


def fixtures() -> list[dict]:
    cases = []

    def add(name, words):
        parsed = [
            CanonicalWord(
                text=w["text"], start_seconds=w["start"], end_seconds=w["end"],
                speaker=w.get("speaker"), kind=w.get("kind", "word"),
            )
            for w in words
        ]
        cases.append({
            "name": name, "words": words,
            "expected": [
                {"start": s.start_seconds, "end": max(s.end_seconds, s.start_seconds + .001),
                 "text": s.text, "speaker": s.speaker}
                for s in sentence_segments_from_words(parsed)
            ],
        })

    def tokens(text, delta=.25):
        return [
            dict(text=t, start=i * delta, end=(i + 1) * delta, speaker="A")
            for i, t in enumerate(text)
        ]

    add("Chinese terminal and quoted punctuation",
        tokens(["今天", "测试", "。", "下一句", "！", "最后", "？"]))
    add("English spacing", [
        dict(text=t, start=i * .2, end=(i + 1) * .2, speaker="A",
             kind="spacing" if t == " " else "word")
        for i, t in enumerate(["Hello", " ", "world", ".", "Next", " ", "sentence", "!"])
    ])
    add("Unpunctuated long monologue", tokens(["词"] * 150))
    add("Prefer clause at hard bound", tokens(["word"] * 13 + [","] + ["next"] * 50))
    add("Clause after ten seconds", tokens(["a"] * 14 + ["，"] + ["b"] * 15, 1))
    add("Pauses and speaker changes", [
        dict(text="one,", start=0, end=1, speaker="A"),
        dict(text="two", start=1.6, end=2, speaker="A"),
        dict(text="three", start=4, end=5, speaker="A"),
        dict(text="four", start=5, end=6, speaker="B"),
    ])
    add("point event and missing speaker", [
        dict(text="Hey!", start=0, end=0, speaker="A"),
        dict(text="yes", start=.1, end=1, speaker=None),
    ])
    return cases


if __name__ == "__main__":
    output = (Path(__file__).resolve().parents[1]
              / "apps/mobile/native/Tests/LintinCoreTests/Resources/ASRSentenceParity.json")
    output.write_text(json.dumps(fixtures(), ensure_ascii=False, indent=2), encoding="utf-8")

from __future__ import annotations

import argparse
import json
from pathlib import Path

from podcast_news_lab.asr.faithful import render_faithful_markdown
from podcast_news_lab.schemas import TranscriptSegment


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("raw_json", type=Path)
    parser.add_argument("corrections_json", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()

    raw = json.loads(args.raw_json.read_text(encoding="utf-8"))
    audit = json.loads(args.corrections_json.read_text(encoding="utf-8"))
    segments = [TranscriptSegment.model_validate(item) for item in raw["segments"]]
    title = str(audit["title"])
    replacements = dict(audit["replacements"])
    rendered = render_faithful_markdown(
        title,
        segments,
        corrections=replacements,
        human_reviewed=False,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(rendered, encoding="utf-8")


if __name__ == "__main__":
    main()

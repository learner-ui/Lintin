"""Export synthetic Web excerpt behavior for the Swift implementation."""
import hashlib
import json
from pathlib import Path

from podcast_news_lab.episodes.knowledge_evidence_excerpt import attach_evidence_excerpt

ROOT = Path(__file__).resolve().parents[3]
texts = [
    "  原始材料及其限定条件必须完整保留。" * 100,
    "A complete source sentence keeps every original detail. " * 40,
    "\u3000中文 e\u0301 👩🏽‍💻 原文的字符坐标必须可以精确还原。\n" * 50,
    "字" * 1001,
    "x" * 11,
    " " * 1000,
    "  An existing short complete original quote.  ",
]
cases = []
for text in texts:
    rows = [{"text": text, "start_seconds": 4.25,
             "_source_segment_ids": ["source-1"], "_owner_topic": [0, 0]}]
    output = {"name": "Synthetic fact"}
    error = None
    try:
        attach_evidence_excerpt(output, rows, field="fact", allow_long_unit=True)
    except ValueError as exc:
        output, error = None, str(exc)
    cases.append({"text": text, "output": output, "error": error})
source = ROOT / "src/podcast_news_lab/episodes/knowledge_evidence_excerpt.py"
target = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/LongEvidenceExcerptParity.json"
record = {"source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(), "cases": cases}
target.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n")

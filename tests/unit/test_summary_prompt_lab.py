import hashlib
import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "summary_prompt_lab",
    ROOT / "experiments/knowledge_reference_lab/summary_prompt_lab.py",
)
assert SPEC and SPEC.loader
summary_prompt_lab = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(summary_prompt_lab)
_resolve_source = summary_prompt_lab._resolve_source
validate_summary_output = summary_prompt_lab.validate_summary_output


def test_summary_output_accepts_only_one_non_empty_field():
    assert validate_summary_output({"summary": "一段摘要"}) == {"summary": "一段摘要"}


@pytest.mark.parametrize(
    "value",
    [{}, {"summary": ""}, {"summary": "摘要", "extra": 1}, {"summary": 3}],
)
def test_summary_output_rejects_wrong_shape(value):
    with pytest.raises(ValueError):
        validate_summary_output(value)


def test_summary_source_kind_keeps_reference_transcripts_in_the_managed_corpus(
    tmp_path, monkeypatch
):
    # A clean checkout must not depend on the developer's ignored reference corpus.
    relative = Path("benchmarks/prompts/local/reference-corpus/短节目/fixture/01-transcript.md")
    source = tmp_path / relative
    source.parent.mkdir(parents=True)
    source.write_text("# Synthetic transcript\n路径与指纹边界测试。\n", encoding="utf-8")
    monkeypatch.setattr(summary_prompt_lab, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(
        summary_prompt_lab, "LOCAL_BENCHMARK_ROOT", tmp_path / "benchmarks/prompts/local"
    )
    case = {
        "source_kind": "reference_transcript",
        "source_path": str(relative),
        "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
    }
    assert _resolve_source(case) == source.resolve()
    source.write_text("Changed fixture", encoding="utf-8")
    with pytest.raises(ValueError, match="source changed"):
        _resolve_source(case)


def test_summary_source_rejects_unmanaged_reference_path():
    with pytest.raises(ValueError, match="managed transcript"):
        _resolve_source(
            {
                "source_kind": "reference_transcript",
                "source_path": "README.md",
                "source_sha256": "x",
            }
        )

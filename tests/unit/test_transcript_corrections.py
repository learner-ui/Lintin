from __future__ import annotations

import json
from pathlib import Path

import pytest

from podcast_news_lab.transcript_corrections import (
    CorrectionRulesError,
    load_correction_rules,
)


def _write_rules(root: Path, *, global_payload: str, episode_payload: str = "{}") -> None:
    (root / "episodes").mkdir(parents=True)
    (root / "global.json").write_text(global_payload, encoding="utf-8")
    (root / "episodes" / "4.json").write_text(episode_payload, encoding="utf-8")
    (root / "episodes" / "index.json").write_text(
        json.dumps({"schema_version": 1, "episode_ids": [4]}),
        encoding="utf-8",
    )


def test_controlled_correction_facts_load_in_stable_order(tmp_path: Path) -> None:
    # Synthetic rules exercise ordering without publishing a personal correction corpus.
    episodes = tmp_path / "episodes"
    episodes.mkdir()
    global_map = {f"原文{i}": f"校正{i}" for i in range(56)}
    order = [*range(5, 73), *range(74, 95), 73, *range(95, 102)]
    (tmp_path / "global.json").write_text(
        json.dumps({"schema_version": 1, "replacements": global_map})
    )
    (episodes / "index.json").write_text(json.dumps({"schema_version": 1, "episode_ids": order}))
    for number in reversed(order):
        item = {"schema_version": 1, "episode_id": number, "replacements": {"示例": str(number)}}
        (episodes / f"{number}.json").write_text(json.dumps(item))
    global_rules, episode_rules = load_correction_rules(tmp_path)

    assert len(global_rules) == 56
    assert len(episode_rules) == 97
    assert tuple(global_rules.items()) == tuple(global_map.items())
    assert tuple(episode_rules)[:3] == (5, 6, 7)
    assert tuple(episode_rules)[87:90] == (93, 94, 73)
    assert tuple(episode_rules) == tuple(order)
    assert episode_rules[101]["示例"] == "101"


def test_loader_rejects_duplicate_json_keys(tmp_path: Path) -> None:
    _write_rules(
        tmp_path,
        global_payload=(
            '{"schema_version": 1, "replacements": {"same": "first", "same": "second"}}'
        ),
        episode_payload='{"schema_version": 1, "episode_id": 4, "replacements": {}}',
    )

    with pytest.raises(CorrectionRulesError, match="duplicate JSON key"):
        load_correction_rules(tmp_path)


def test_loader_rejects_episode_filename_mismatch(tmp_path: Path) -> None:
    _write_rules(
        tmp_path,
        global_payload=json.dumps({"schema_version": 1, "replacements": {"source": "target"}}),
        episode_payload=json.dumps({"schema_version": 1, "episode_id": 5, "replacements": {}}),
    )

    with pytest.raises(CorrectionRulesError, match="does not match filename"):
        load_correction_rules(tmp_path)


def test_loader_rejects_non_text_replacement_values(tmp_path: Path) -> None:
    _write_rules(
        tmp_path,
        global_payload=json.dumps({"schema_version": 1, "replacements": {"source": None}}),
        episode_payload=json.dumps({"schema_version": 1, "episode_id": 4, "replacements": {}}),
    )

    with pytest.raises(CorrectionRulesError, match="target must be text"):
        load_correction_rules(tmp_path)

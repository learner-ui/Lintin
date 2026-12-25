import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from experiments.knowledge_reference_lab.evaluate_reference_alignment import (
    _attempt_from_report,
    build_alignment_report,
    compare_record,
    flatten_local_mindmap,
    flatten_reference_mindmap,
    normalize_title,
    ordered_alignment,
    output_field_items,
    reference_records,
    resolve_reference,
    shape_from_items,
    title_similarity,
)


class ReferenceEvaluationTests(unittest.TestCase):
    def test_failed_final_stage_is_not_replaced_with_valid_planner(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "1-r1.json"
            failed = {
                "status": "FAILED",
                "prompt_version": "expansion",
                "validation_error": "source outside topic",
                "output": {"mindmap": {"children": []}},
            }
            path.write_text(
                json.dumps(
                    [
                        {"status": "SUCCEEDED", "valid": True, "output": {"outline": []}},
                        failed,
                    ]
                )
            )
            selected, count = _attempt_from_report(path)
            self.assertEqual(selected, failed)
            self.assertEqual(count, 2)

    def test_empty_preflight_report_is_an_incomplete_case(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "3965-r1.json"
            path.write_text("[]")
            selected, count = _attempt_from_report(path)
            self.assertEqual(selected["episode_id"], "3965")
            self.assertEqual(selected["status"], "NOT_RUN")
            self.assertEqual(count, 0)

    def test_trial_outcomes_require_valid_final_knowledge_and_preserve_identity(self):
        module = "experiments.knowledge_reference_lab.evaluate_reference_alignment"
        with TemporaryDirectory() as directory:
            root = Path(directory)
            reference_root, run_root = root / "reference", root / "runs"
            reference_root.mkdir()
            run_root.mkdir()
            (reference_root / "manifest.json").write_text("[]")
            (run_root / "manifest.json").write_text(
                json.dumps(
                    {
                        "cases": [
                            {"episode_id": 1, "reference_episode_id": "ref"},
                        ]
                    }
                )
            )
            complete = {
                "episode_id": 1,
                "status": "SUCCEEDED",
                "valid": True,
                "output": {"mindmap": {"children": []}},
            }
            planner = {**complete, "output": {"outline": []}}
            final_stages = [
                complete,
                {**complete, "status": "FAILED", "validation_error": "bad source"},
                planner,
                {**complete, "valid": False},
                {**complete, "status": "RUNNING"},
            ]
            for index, final in enumerate(final_stages):
                (run_root / f"1-r{index}.json").write_text(json.dumps([planner, final]))
            with (
                patch(
                    f"{module}.reference_records",
                    return_value=[
                        {"episode_id": "ref", "title": "Reference"},
                    ],
                ),
                patch(f"{module}.local_episode_titles", return_value={"1": "Local"}),
                patch(
                    f"{module}.compare_record", return_value={"diagnostic_only": True}
                ) as compare,
            ):
                report = build_alignment_report(reference_root, run_root, database_path=root / "db")
            self.assertEqual(compare.call_count, 1)
            self.assertEqual(report["successful_trial_count"], 1)
            self.assertEqual(report["failed_trial_count"], 1)
            self.assertEqual(report["incomplete_trial_count"], 3)
            self.assertEqual(report["matched_trial_count"], 5)
            self.assertEqual(report["comparable_trial_count"], 1)
            self.assertEqual(report["unmatched_or_ambiguous_trial_count"], 0)
            self.assertIsNone(report["trials"][1]["comparison"])
            self.assertEqual(report["trials"][1]["validation_error"], "bad source")
            self.assertFalse(report["target_95_proven"])

    def test_title_normalization_removes_decoration_but_keeps_cjk_and_words(self):
        self.assertEqual(normalize_title(" No.216 ⚔️ 红衣大炮 "), "no216红衣大炮")
        self.assertEqual(
            title_similarity("No.216 红衣大炮", "No.216 ⚔️ 红衣大炮"),
            1.0,
        )

    def test_reference_resolution_marks_close_ties_ambiguous(self):
        references = [
            {"episode_id": "a", "title": "苹果与华为的竞争"},
            {"episode_id": "b", "title": "苹果与华为的竞争"},
        ]
        result = resolve_reference("1", "苹果与华为的竞争", references)
        self.assertEqual(result["status"], "ambiguous")
        self.assertIsNone(result["reference_episode_id"])

    def test_explicit_manifest_identity_overrides_title_heuristic(self):
        references = [
            {"episode_id": "podwise-a", "title": "同名节目"},
            {"episode_id": "podwise-b", "title": "同名节目"},
        ]
        result = resolve_reference(
            "local-1",
            "本地标题已经变化",
            references,
            reference_episode_id="podwise-b",
        )
        self.assertEqual(result["status"], "matched_explicit")
        self.assertEqual(result["reference_episode_id"], "podwise-b")
        self.assertEqual(result["mapping_source"], "manifest")

    def test_unknown_explicit_manifest_identity_does_not_fallback(self):
        references = [{"episode_id": "podwise-a", "title": "很相近的标题"}]
        result = resolve_reference(
            "local-1",
            "很相近的标题",
            references,
            reference_episode_id="missing",
        )
        self.assertEqual(result["status"], "invalid_explicit_mapping")
        self.assertIsNone(result["reference_episode_id"])
        self.assertEqual(result["candidate_reference_episode_id"], "missing")

    def test_local_groups_are_transparent_and_content_depth_is_stable(self):
        mindmap = {
            "children": [
                {
                    "kind": "group",
                    "name": "Part",
                    "children": [
                        {
                            "name": "Chapter",
                            "children": [
                                {"name": "Topic", "children": ["Fact"]},
                            ],
                        }
                    ],
                }
            ]
        }
        items = flatten_local_mindmap(mindmap)
        self.assertEqual(
            [(x["depth"], x["text"]) for x in items],
            [(1, "Chapter"), (2, "Topic"), (3, "Fact")],
        )
        self.assertEqual(shape_from_items(items)["fact_count"], 1)

    def test_native_reference_tree_is_read_without_requiring_xmind_package(self):
        with TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "02-mindmap.json").write_text(
                json.dumps(
                    [
                        {
                            "rootTopic": {
                                "children": {
                                    "attached": [
                                        {
                                            "title": "Chapter",
                                            "children": {
                                                "attached": [
                                                    {
                                                        "title": "Topic",
                                                        "children": {
                                                            "attached": [{"title": "Fact"}]
                                                        },
                                                    }
                                                ]
                                            },
                                        }
                                    ]
                                }
                            }
                        }
                    ]
                ),
                encoding="utf-8",
            )
            items = flatten_reference_mindmap(folder, [])
            self.assertEqual(
                shape_from_items(items),
                {
                    "chapter_count": 1,
                    "topic_count": 1,
                    "fact_count": 1,
                    "topic_counts": [1],
                    "fact_counts": [1],
                },
            )

    def test_reference_records_load_complete_corpus_entry(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / "sample"
            folder.mkdir()
            (root / "manifest.json").write_text(
                json.dumps(
                    [
                        {"id": "reference-1", "title": "Synthetic episode", "folder": "sample"},
                        {"id": "missing", "title": "Not captured", "folder": "absent"},
                    ]
                )
            )
            chapter = {"title": "Chapter", "children": {"attached": []}}
            (folder / "02-mindmap.json").write_text(
                json.dumps(
                    [
                        {"rootTopic": {"children": {"attached": [chapter]}}},
                    ]
                )
            )
            outputs = {"outline": [{"kind": "chapter", "title": "Chapter"}]}
            with patch(
                "experiments.knowledge_reference_lab.evaluate_reference_alignment.parse_output_items",
                return_value=outputs,
            ) as parse:
                records = reference_records(root)
            parse.assert_called_once_with(folder)
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0]["episode_id"], "reference-1")
            self.assertEqual(records[0]["outputs"], outputs)
            self.assertEqual(shape_from_items(records[0]["mindmap_items"])["chapter_count"], 1)

    def test_ordered_alignment_reports_insertions_without_shifting_later_matches(self):
        reference = [{"index": 0, "text": "alpha"}, {"index": 1, "text": "beta"}]
        local = [
            {"index": 0, "text": "alpha"},
            {"index": 1, "text": "unrelated extra"},
            {"index": 2, "text": "beta"},
        ]
        result = ordered_alignment(reference, local, threshold=0.5)
        self.assertEqual(
            [(pair["reference_index"], pair["local_index"]) for pair in result["pairs"]],
            [(0, 0), (1, 2)],
        )
        self.assertEqual(result["unmatched_local_indices"], [1])

    def test_field_normalization_keeps_question_and_answer_together(self):
        items = output_field_items({"qa": [{"question": "Why?", "answer": "Because."}]}, "qa")
        self.assertEqual(items[0]["text"], "Why? Because.")

    def test_compare_record_checks_shared_outline_and_mindmap_identity(self):
        output = {
            "outline": [{"title": "Chapter", "preview": "A"}],
            "mindmap": {
                "children": [
                    {"name": "Chapter", "children": [{"name": "Topic", "children": ["Fact"]}]}
                ]
            },
            "summary": "A",
            "takeaways": ["A"],
            "qa": [],
            "keywords": [],
            "highlights": [],
        }
        reference = {
            "episode_id": "ref",
            "title": "Title",
            "outputs": {
                "outline": [{"title": "Chapter", "text": "A"}],
                "mindmap": [],
                "summary": [{"text": "A"}],
                "takeaways": [{"text": "A"}],
                "qa": [],
                "keywords": [],
                "highlights": [],
            },
            "mindmap_items": [
                {"depth": 1, "chapter_order": 1, "text": "Chapter"},
                {"depth": 2, "chapter_order": 1, "text": "Topic"},
                {"depth": 3, "chapter_order": 1, "text": "Fact"},
            ],
        }
        result = compare_record(reference, output)
        self.assertTrue(result["cross_field"]["local_outline_mindmap_chapter_count"])
        self.assertEqual(result["mindmap"]["local_shape"]["fact_count"], 1)


if __name__ == "__main__":
    unittest.main()

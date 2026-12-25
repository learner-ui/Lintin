import unittest

from experiments.knowledge_reference_lab.annotate_reference_corpus import (
    compact,
    match_candidates,
    parse_segments,
    source_terms,
    validate_annotation,
)
from experiments.knowledge_reference_lab.compare_reference_output import (
    align_chapters_by_position,
    title_similarity,
)


class ReferenceAnnotationTests(unittest.TestCase):
    def test_parse_segments_preserves_source_order_and_locates(self):
        text = (
            "# Transcript\n\n**Host:**\n[(00:00)](https://example.test/?locate=0)\n"
            "Alpha\n\n**Guest:**\n[(00:03)](https://example.test/?locate=3)\nBeta\n"
        )
        segments = parse_segments(text)
        self.assertEqual([item["locate"] for item in segments], [0.0, 3.0])
        self.assertEqual([item["speaker"] for item in segments], ["Host", "Guest"])

    def test_cjk_terms_are_reusable_and_compact_normalizes_whitespace(self):
        terms = source_terms("华为 AI 芯片")
        self.assertIn("华为", terms)
        self.assertIn("芯片", terms)
        self.assertEqual(compact(" A\n B "), "AB")

    def test_candidates_are_scored_and_bounded(self):
        segments = [
            {
                "segment_index": 0,
                "locate": 0.0,
                "display_time": "00:00",
                "text": "华为芯片研发投入",
            },
            {"segment_index": 1, "locate": 2.0, "display_time": "00:02", "text": "无关内容"},
        ]
        result = match_candidates("华为芯片", segments)
        self.assertEqual(result[0]["segment_index"], 0)
        self.assertLessEqual(len(result), 3)
        self.assertIn("matched_terms", result[0])

    def test_annotation_validator_rejects_missing_output_category(self):
        result = {
            "manual_annotation": {"chapters": [{"start_locate": 0}]},
            "chapters": [{"start_locate": 0}],
            "transcript": {"segments": [{"locate": 0}]},
            "outputs": {"summary": [{"source_status": "candidate_overlap"}]},
        }
        with self.assertRaises(ValueError):
            validate_annotation(result)

    def test_title_similarity_is_bounded_and_rewards_shared_terms(self):
        self.assertGreater(title_similarity("华为利润下降", "华为上半年利润同比下降"), 0.2)
        self.assertLessEqual(title_similarity("完全不同", "另一个主题"), 1.0)

    def test_chapter_alignment_preserves_audio_order(self):
        aligned = align_chapters_by_position(
            [{"title": "参考一"}, {"title": "参考二"}],
            [{"title": "本地一"}],
        )
        self.assertEqual([item["reference_order"] for item in aligned], [1, 2])
        self.assertEqual([item["local_order"] for item in aligned], [1, None])


if __name__ == "__main__":
    unittest.main()

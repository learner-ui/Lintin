from copy import deepcopy

import pytest
from test_knowledge_reading import reading_output
from test_knowledge_spine import SEGMENTS
from test_knowledge_spine_editorial import editorial_plan

from podcast_news_lab.episodes.knowledge_reading_edit import (
    apply_reading_edits,
    reading_copyedit_batches,
    reading_edit_batches,
    reading_edit_items,
    validate_reading_edits,
)


def test_copyediting_has_complete_topic_sources_and_keeps_one_shared_title():
    draft, plan = reading_output(), editorial_plan()
    items = reading_edit_items(draft, plan, SEGMENTS)
    assert [row["text"] for row in items[0]["source"]] == [s["text"] for s in SEGMENTS[:2]]
    edits = [{"id": i["id"], "content": deepcopy(i["draft"]),
              "source_indices": i["source_indices"] or [i["source"][0]["source_index"]]}
             for i in items]
    edits[0]["content"]["title"] = "校订后的标题"
    assert validate_reading_edits({"edits": edits}, items)["edits"] == edits
    output, corrected_plan = apply_reading_edits(draft, plan, edits)
    assert corrected_plan["chapters"][0]["title"] == "校订后的标题"
    assert plan["chapters"][0]["title"] != "校订后的标题"
    assert output["chapter_previews"] == [c["preview"] for c in corrected_plan["chapters"]]
    assert [item for batch in reading_edit_batches(items) for item in batch] == items
    assert all(len(batch) <= 5 for batch in reading_edit_batches(items))


def test_copyedit_applies_factual_corrections_to_public_fields_without_changing_sources():
    draft, plan = reading_output(), editorial_plan()
    original = deepcopy((draft, plan, SEGMENTS))
    items = reading_edit_items(draft, plan, SEGMENTS)
    edits = [{"id": item["id"], "content": deepcopy(item["draft"]),
              "source_indices": item["source_indices"]} for item in items]
    takeaway = next(edit for edit in edits if edit["id"] == "takeaways/0")
    takeaway["content"]["text"] = "公司已签署协议，交易仍需批准。"
    takeaway["source_indices"] = [1]
    chapter = next(edit for edit in edits if edit["id"] == "chapter/0")
    chapter["content"] = {"title": "合并计划", "preview": "交易仍需批准，尚未完成。"}
    checked = validate_reading_edits({"edits": edits}, items)
    output, edited_plan = apply_reading_edits(draft, plan, checked["edits"])
    assert output["takeaways"][0] == {
        "text": "公司已签署协议，交易仍需批准。", "source_indices": [1],
    }
    assert output["chapter_previews"][0] == "交易仍需批准，尚未完成。"
    assert edited_plan["chapters"][0]["title"] == "合并计划"
    assert (draft, plan, SEGMENTS) == original


def test_copyedit_normalizes_only_source_layout_and_preserves_original_data():
    segments = deepcopy(SEGMENTS)
    segments[0]["text"] = "只 在 部 分 城 市 ， 基 本 没 有 人 退 出。"
    items = reading_edit_items(reading_output(), editorial_plan(), segments)
    assert items[0]["source"][0]["text"] == "只在部分城市，基本没有人退出。"
    assert segments[0]["text"] == "只 在 部 分 城 市 ， 基 本 没 有 人 退 出。"


def test_highlight_copyediting_keeps_source_packets_separate_without_dropping_items():
    items = reading_edit_items(reading_output(), editorial_plan(), SEGMENTS)
    batches = reading_copyedit_batches(items)
    assert [item["id"] for batch in batches for item in batch] == [item["id"] for item in items]
    assert all(all(i["kind"] == "highlights" for i in batch)
               or all(i["kind"] != "highlights" for i in batch) for batch in batches)
    assert all("quote_candidates" not in item for item in items)


@pytest.mark.parametrize("mutation", ["drop", "id", "source", "empty"])
def test_copyedit_rejects_changed_identity_missing_content_and_wrong_source(mutation):
    item = reading_edit_items(reading_output(), editorial_plan(), SEGMENTS)[0]
    output = {"edits": [{"id": item["id"], "content": deepcopy(item["draft"]),
                         "source_indices": [0]}]}
    if mutation == "drop":
        output["edits"] = []
    elif mutation == "id":
        output["edits"][0]["id"] = "other/0"
    elif mutation == "source":
        output["edits"][0]["source_indices"] = [2]
    else:
        output["edits"][0]["content"]["preview"] = ""
    with pytest.raises(ValueError):
        validate_reading_edits(output, [item])

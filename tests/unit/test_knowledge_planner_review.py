import json

from podcast_news_lab.episodes import knowledge_planning as planning


def test_opt_in_planner_review_runs_after_initial_plan_and_keeps_reviewed_outline(monkeypatch):
    class Prompt:
        def __init__(self, task):
            self.version = f"{task}-version"
            self.system = task
            self.user = task
            self.user_template = ""

        def render(self, **values):
            self.user = json.dumps(values, ensure_ascii=False)
            return self

    monkeypatch.setattr(planning, "get_prompt", lambda task, version=None: Prompt(task))
    outline = {
        "outline": [{
            "title": "独立中心问题",
            "preview": "这是一段完整的章节说明。",
            "anchor_index": 0,
            "topics": [{"title": "具体主题", "focus": "具体问题", "anchor_index": 0}],
        }]
    }
    calls = []

    def run_ai(**kwargs):
        calls.append(kwargs["task"])
        if kwargs["task"] in {"knowledge.plan", "knowledge.plan.review"}:
            output = outline
        else:
            output = {
                "summary": "摘要",
                "takeaways": [],
                "outline": [{**outline["outline"][0], "start_seconds": 0}],
                "mindmap": {
                    "name": "root",
                    "children": [{"name": "独立中心问题", "children": [
                        {"name": "具体主题", "children": [{"name": "事实"}]}
                    ]}],
                },
                "keywords": [],
                "highlights": [],
                "qa": [],
                "coverage": [],
            }
        return {"run_id": f"run-{len(calls)}", "output": kwargs["output_validator"](output)}

    service = planning.PlannedKnowledgeGeneration(
        run_ai,
        "原文",
        outline_first=True,
        planner_coverage_review=True,
    )
    result = service(
        task="knowledge",
        episode_id=1,
        provider_id=7,
        citations=[{"transcript_language": "zh", "transcript_anchors": [{"start_seconds": 0}]}],
        output_validator=lambda output: output,
    )
    assert calls == ["knowledge.plan", "knowledge.plan.review", "knowledge"]
    assert result["output"]["summary"] == "摘要"

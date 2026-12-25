"""Library Ask as a podcast guide (user decision 2026-10-28).

Our transcript corpus is small, so Ask no longer waits for transcript evidence. One model call
decides whether the question is about podcasts or listening (anything else is declined) and
writes search keywords; those keywords search episode titles and show notes in our catalog and
in Apple's directory; a second call answers and cites the relevant candidates as [n]. The
answer may use general knowledge, but anything it says about an episode must come from that
episode's listed title and notes. The candidates are stored as the run's citations, so an
answer replays with the same numbering and the cited ones become the recommendation cards.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from podcast_news_lab.api.schemas import AskRequest
from podcast_news_lab.discovery.podcast_identity import normalize_text

LOGGER = logging.getLogger(__name__)

MAX_QUERIES = 4
CANDIDATE_LIMIT = 24
EXCERPT_LIMIT = 300
OUT_OF_SCOPE_MODE = "out-of-scope"
OUT_OF_SCOPE_ANSWER = (
    "这个问题和播客收听关系不大，我在这里只能帮你找节目、了解节目在讲什么，"
    "或推荐和某个话题相关的播客。换个和播客有关的问题试试吧。"
)

SearchEpisodes = Callable[[str], Sequence[Mapping[str, Any]]]


def _excerpt(value: object) -> str:
    text = " ".join(str(value or "").split())
    return text if len(text) <= EXCERPT_LIMIT else text[: EXCERPT_LIMIT - 1] + "…"


def _local_candidate(episode: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "episode",
        "episode_id": int(episode["id"]),
        "episode_title": str(episode["title"]),
        "podcast_title": str(episode.get("podcast_title") or ""),
        "podcast_image_url": episode.get("podcast_image_url"),
        "published_at": episode.get("published_at"),
        "start_seconds": 0.0,
        "end_seconds": None,
        "text": _excerpt(episode.get("description")),
        "source_layer": "shownotes",
        "apple": None,
    }


def _directory_candidate(episode: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "episode",
        "episode_id": int(episode["episode_id"]) if episode.get("episode_id") else None,
        "episode_title": str(episode["title"]),
        "podcast_title": str(episode.get("podcast_title") or ""),
        "podcast_image_url": episode.get("image_url"),
        "published_at": episode.get("published_at"),
        "start_seconds": 0.0,
        "end_seconds": None,
        "text": _excerpt(episode.get("description")),
        "source_layer": "shownotes",
        "apple": {
            "track_id": str(episode["track_id"]),
            "collection_id": str(episode.get("collection_id") or ""),
            "country": str(episode.get("country") or "cn"),
        },
    }


def gather_candidates(
    local: Sequence[Sequence[Mapping[str, Any]]],
    directory: Sequence[Sequence[Mapping[str, Any]]],
    *,
    limit: int = CANDIDATE_LIMIT,
) -> list[dict[str, Any]]:
    """Round-robin over the queries, catalog before directory, one entry per episode."""
    queues = [[_local_candidate(item) for item in hits] for hits in local] + [
        [_directory_candidate(item) for item in hits] for hits in directory
    ]
    seen: set[object] = set()
    candidates: list[dict[str, Any]] = []
    for position in range(max((len(queue) for queue in queues), default=0)):
        for queue in queues:
            if position >= len(queue) or len(candidates) >= limit:
                continue
            candidate = queue[position]
            keys = {
                ("title", normalize_text(candidate["podcast_title"]),
                 normalize_text(candidate["episode_title"])),
            }  # fmt: skip
            if candidate["episode_id"] is not None:
                keys.add(("local", candidate["episode_id"]))
            if candidate["apple"]:
                keys.add(("apple", candidate["apple"]["track_id"]))
            if keys & seen:
                continue
            seen |= keys
            candidates.append(candidate)
    return candidates


def candidate_blocks(candidates: Sequence[Mapping[str, Any]]) -> str:
    blocks = []
    for index, candidate in enumerate(candidates, start=1):
        date = str(candidate.get("published_at") or "")[:10]
        heading = f"[{index}] {candidate['podcast_title']} / {candidate['episode_title']}"
        blocks.append(
            "\n".join(
                line
                for line in (
                    heading + (f"（{date}）" if date else ""),
                    f"节目说明：{candidate['text']}" if candidate["text"] else "",
                )
                if line
            )
        )
    return "\n\n".join(blocks)


def _queries(plan: Mapping[str, Any], question: str) -> list[str]:
    queries = []
    for value in plan.get("queries") or []:
        query = " ".join(str(value).split())[:40]
        if query and query not in queries:
            queries.append(query)
    return queries[:MAX_QUERIES] or [question.strip()[:40]]


def _ai_meta(result: Mapping[str, Any]) -> dict[str, Any]:
    keys = ("run_id", "provider", "model", "api_mode", "reasoning_effort", "latency_ms", "usage")
    return {key: result.get(key) for key in keys}


class PodcastGuideService:
    def __init__(
        self,
        *,
        prompt_loader: Callable[[str], Any],
        run_ai: Callable[..., Mapping[str, Any]],
        search_local: SearchEpisodes,
        search_directory: SearchEpisodes,
    ) -> None:
        self.prompt_loader = prompt_loader
        self.run_ai = run_ai
        self.search_local = search_local
        self.search_directory = search_directory

    def _search(self, queries: list[str]) -> tuple[list[list[Any]], list[list[Any]], list[str]]:
        errors: list[str] = []

        def directory(query: str) -> list[Any]:
            try:
                return list(self.search_directory(query))
            except Exception as exc:  # noqa: BLE001 - the catalog still answers without Apple
                LOGGER.warning("podcast guide directory search failed: %s", type(exc).__name__)
                errors.append(f"directory: {type(exc).__name__}")
                return []

        with ThreadPoolExecutor(max_workers=MAX_QUERIES) as pool:
            pending = [pool.submit(directory, query) for query in queries]
            local = [list(self.search_local(query)) for query in queries]
            remote = [future.result() for future in pending]
        return local, remote, errors

    def answer(self, request: AskRequest) -> dict[str, Any]:
        conversation = "\n".join(
            f"{'用户' if message.role == 'user' else '助手'}：{message.content}"
            for message in request.context[-6:]
        )
        prefix = f"最近对话（只用于理解指代）：\n{conversation}\n\n" if conversation else ""
        plan_prompt = self.prompt_loader("library.guide_plan").render(
            conversation_prefix=prefix, question=request.question
        )
        retrieval: dict[str, Any] = {
            "configured_mode": "guide",
            "active_pipeline": "podcast_guide",
            "run_id": None,
        }
        try:
            plan = self.run_ai(
                task="ask",
                audit_task="ask.plan",  # not an answer: kept out of the Ask history
                system=plan_prompt.system,
                user=plan_prompt.user,
                question=request.question,
                json_output=True,
                provider_id=request.provider_id,
                prompt_version=plan_prompt.version,
            )
        except Exception as exc:  # noqa: BLE001 - the answer prompt repeats the scope rule
            # The failed run is audited; search with the question itself instead.
            LOGGER.warning("podcast guide plan failed: %s", type(exc).__name__)
            plan = {}
            retrieval["plan_error"] = type(exc).__name__
        output = plan.get("output") if isinstance(plan.get("output"), Mapping) else {}
        if output.get("in_scope") is False:
            return {
                "question": request.question,
                "answer": OUT_OF_SCOPE_ANSWER,
                "citations": [],
                "mode": OUT_OF_SCOPE_MODE,
                "ai": _ai_meta(plan),
                "ai_error": None,
                "retrieval": retrieval,
                "paid_api_used": True,
            }

        queries = _queries(output, request.question)
        local, remote, errors = self._search(queries)
        candidates = gather_candidates(local, remote)
        retrieval |= {
            "queries": queries,
            "candidate_count": len(candidates),
            "source_count": len(candidates),
            **({"fallback": "; ".join(errors)} if errors else {}),
        }
        answer_prompt = self.prompt_loader("library.guide_answer").render(
            conversation_prefix=prefix,
            question=request.question,
            candidate_blocks=candidate_blocks(candidates) or "（没有找到候选节目）",
        )
        result = self.run_ai(
            task="ask",
            system=answer_prompt.system,
            user=answer_prompt.user,
            question=request.question,
            citations=candidates,
            provider_id=request.provider_id,
            prompt_version=answer_prompt.version,
        )
        return {
            "question": request.question,
            "answer": str(result["output"]),
            "citations": candidates,
            "mode": "ai-podcast-guide",
            "ai": _ai_meta(result),
            "ai_error": None,
            "retrieval": retrieval,
            "paid_api_used": True,
        }

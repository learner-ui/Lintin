"""Application service for grounded library Ask and episode chat."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from typing import Any

from podcast_news_lab.api.schemas import AskRequest
from podcast_news_lab.ask.episode_context import (
    EpisodeChatUnavailable,
    citation_blocks,
    transcript_citations,
)
from podcast_news_lab.ask.guide import PodcastGuideService
from podcast_news_lab.search.contracts import RetrievalMode, RetrievalQuery, TranscriptCandidate
from podcast_news_lab.search.pipeline import HybridRetrievalPipeline


class AskService:
    """Coordinate retrieval, grounded fallback, and optional AI answering.

    Legacy FTS/corrected-section retrieval remains an injected compatibility
    port while the service owns the retrieval-mode decision and always routes
    v2/shadow retrieval through the existing ``HybridRetrievalPipeline``.
    """

    def __init__(
        self,
        *,
        pipeline: HybridRetrievalPipeline,
        retrieval_mode: str,
        legacy_citations: Callable[
            [list[str], list[str], int | None, list[str], int], list[dict[str, Any]]
        ],
        episode_context_citations: Callable[[int, int], list[dict[str, Any]]],
        provider_loader: Callable[[int | None], Mapping[str, Any]],
        secret_loader: Callable[[str], str | None],
        prompt_loader: Callable[[str], Any],
        run_ai: Callable[..., Mapping[str, Any]],
        candidate_to_citation: Callable[[TranscriptCandidate], dict[str, Any]],
        grounded_answer: Callable[[str, list[dict[str, Any]], list[str]], str],
        transcript_context_loader: Callable[[int], Mapping[str, Any]] | None = None,
        guide: PodcastGuideService | None = None,
    ) -> None:
        self.pipeline = pipeline
        self.retrieval_mode = retrieval_mode
        self.legacy_citations = legacy_citations
        self.episode_context_citations = episode_context_citations
        self.provider_loader = provider_loader
        self.secret_loader = secret_loader
        self.prompt_loader = prompt_loader
        self.run_ai = run_ai
        self.candidate_to_citation = candidate_to_citation
        self.grounded_answer = grounded_answer
        self.transcript_context_loader = transcript_context_loader
        self.guide = guide

    def answer(
        self, request: AskRequest, *, emit: Callable[[dict[str, Any]], None] | None = None
    ) -> dict[str, Any]:
        selected_provider = self.provider_loader(request.provider_id)
        selected_secret = self.secret_loader(str(selected_provider["secret_account"]))
        if request.episode_id is not None and self.transcript_context_loader is not None:
            if selected_provider["enabled"] and selected_secret:
                return self._answer_episode(request, emit)
            if emit is not None:
                raise EpisodeChatUnavailable("请先在设置中启用文本模型，再与本集对话。")
        # Library Ask with a model answers as a podcast guide; without one it stays the
        # extractive transcript search below.
        if (
            request.episode_id is None
            and self.guide is not None
            and selected_provider["enabled"]
            and selected_secret
        ):
            return self.guide.answer(request)
        prior_user_question = next(
            (message.content for message in reversed(request.context) if message.role == "user"),
            "",
        )
        follow_up_markers = (
            "为什么",
            "然后呢",
            "还有呢",
            "具体呢",
            "这意味着什么",
            "它",
            "这个",
            "这件事",
            "他们",
            "其",
        )
        retrieval_question = request.question
        if prior_user_question and (
            len(request.question.strip()) <= 18
            or any(marker in request.question for marker in follow_up_markers)
        ):
            retrieval_question = f"{prior_user_question} {request.question}"

        cleaned = retrieval_question
        # Strip conversational lead-ins before deriving entity anchors. The
        # lead-in in questions such as “我怎样才能更高效地学习人工智能” is
        # not evidence and must not become a searchable anchor like “我怎样”.
        cleaned = re.sub(
            r"^(?:我想知道|我想了解|请告诉我|请问|我怎样才能|我如何才能|我怎么才能|怎样才能|如何才能|怎么才能)",
            "",
            cleaned,
        )
        for filler in (
            "这一集",
            "这一期",
            "这集",
            "本集",
            "节目",
            "主要",
            "讲了",
            "讲的",
            "是什么",
            "为什么",
            "如何",
            "哪些",
            "怎么",
            "请问",
            "关于",
            "内容",
            "更高效地",
        ):
            cleaned = cleaned.replace(filler, "")
        cleaned = cleaned.strip("？?，,。.!！ ") or request.question.strip()
        cleaned = (
            re.sub(
                r"(?:的)?(?:价格|金额|比例|日期)?(?:是)?(?:多少|什么时候)$",
                "",
                cleaned,
            ).rstrip("的是")
            or cleaned
        )
        candidate_queries = [cleaned]
        compact = re.sub(r"[^A-Za-z0-9\u4e00-\u9fff]+", "", cleaned)
        chinese_runs = re.findall(r"[\u4e00-\u9fff]{2,}", compact)
        english_tokens = re.findall(r"[A-Za-z][A-Za-z0-9.+-]{1,30}", cleaned)
        score_terms: list[str] = []
        for run in chinese_runs:
            if len(run) <= 4:
                candidate_queries.append(run)
            else:
                candidate_queries.extend(run[index : index + 4] for index in range(len(run) - 3))
            # Short Chinese fragments are high-frequency noise in transcripts;
            # use four-character windows for both retrieval and citation scoring.
            score_terms.extend(
                run[index : index + 4] for index in range(max(1, len(run) - 3))
            )
        candidate_queries.extend(english_tokens)
        score_terms.extend(english_tokens)
        if cleaned != retrieval_question.strip():
            candidate_queries.append(retrieval_question.strip())

        unique_score_terms = list(dict.fromkeys(score_terms))
        anchor_source = cleaned
        for generic_term in (
            "价格",
            "金额",
            "比例",
            "日期",
            "原因",
            "新闻",
            "消息",
            "提到",
            "介绍",
            "讨论",
            "高",
            "低",
            "贵",
            "便宜",
            "今天",
            "现在",
            "最近",
            "本期",
            "这一期",
            "这一集",
            "节目",
            "天气",
            "怎样",
            "才能",
            "怎么样",
            "什么",
            "怎么",
        ):
            anchor_source = anchor_source.replace(generic_term, "")
        anchor_runs = re.findall(r"[\u4e00-\u9fff]{2,}", anchor_source)
        anchor_terms = list(english_tokens)
        for run in anchor_runs:
            anchor_terms.extend(
                run[index : index + 4] for index in range(max(1, len(run) - 3))
            )
        anchor_terms = list(dict.fromkeys(anchor_terms))
        candidate_queries = anchor_terms + candidate_queries
        unique_score_terms = list(dict.fromkeys(anchor_terms + unique_score_terms))

        retrieval_meta: dict[str, Any] = {
            "configured_mode": self.retrieval_mode,
            "active_pipeline": "legacy",
            "run_id": None,
        }
        v2_citations: list[dict[str, Any]] | None = None
        if self.retrieval_mode in {"shadow", "v2"}:
            try:
                retrieval_result = self.pipeline.retrieve(
                    RetrievalQuery(
                        text=retrieval_question,
                        corpus_slug="library",
                        mode=(
                            RetrievalMode.EPISODE
                            if request.episode_id is not None
                            else RetrievalMode.LIBRARY
                        ),
                        episode_id=request.episode_id,
                        limit=request.limit,
                        candidate_limit=min(100, max(50, request.limit * 4)),
                    )
                )
                v2_citations = [
                    self.candidate_to_citation(candidate) for candidate in retrieval_result.sources
                ]
                retrieval_meta |= {
                    "run_id": retrieval_result.run_id,
                    "method": retrieval_result.retrieval_mode,
                    "candidate_count": len(retrieval_result.candidates),
                    "source_count": len(retrieval_result.sources),
                }
            except Exception:
                retrieval_meta["fallback"] = "v2_retrieval_failed"

        if self.retrieval_mode == "v2" and v2_citations is not None:
            citations = v2_citations
            retrieval_run_id: str | None = str(retrieval_meta["run_id"])
            retrieval_meta["active_pipeline"] = "v2"
        else:
            citations = self.legacy_citations(
                candidate_queries,
                unique_score_terms,
                request.episode_id,
                anchor_terms,
                request.limit,
            )
            retrieval_run_id = None
            if self.retrieval_mode == "shadow" and v2_citations is not None:
                retrieval_meta["shadow_source_count"] = len(v2_citations)

        if request.episode_id is not None and not citations:
            overview_markers = (
                "讲什么",
                "讲了什么",
                "主要内容",
                "核心内容",
                "主题是什么",
                "总结一下",
                "概要",
                "重点是什么",
            )
            overview_remainder = request.question
            for marker in overview_markers + ("这期", "这一集", "这一期", "节目"):
                overview_remainder = overview_remainder.replace(marker, "")
            meaningful_terms = re.findall(
                r"[A-Za-z0-9\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]{2,}",
                overview_remainder,
            )
            if (
                any(marker in request.question for marker in overview_markers)
                and not meaningful_terms
            ):
                citations = self.episode_context_citations(request.episode_id, request.limit)
                if citations:
                    retrieval_meta["fallback"] = "episode_context"

        if any(token in retrieval_question for token in ("价格", "多少钱", "月费", "售价")):
            price_markers = ("月费", "价格", "售价", "美元", "元起", "每月", "每个月")
            citations.sort(
                key=lambda item: (
                    -sum(1 for marker in price_markers if marker in str(item.get("text") or "")),
                    -int(item.get("relevance_score") or 0),
                    -int(item["episode_id"]),
                )
            )
        answer = self.grounded_answer(retrieval_question, citations, unique_score_terms)
        mode = "extractive-grounded-search"
        ai_meta: dict[str, Any] | None = None
        ai_error: str | None = None
        if citations and selected_provider["enabled"] and selected_secret:
            source_blocks = []
            for index, citation in enumerate(citations, start=1):
                source_blocks.append(
                    "\n".join(
                        (
                            f"[{index}] {citation['podcast_title']} / {citation['episode_title']}",
                            f"时间：{float(citation['start_seconds']):.2f} 秒",
                            f"原文：{citation['text']}",
                        )
                    )
                )
            try:
                conversation = "\n".join(
                    f"{'用户' if message.role == 'user' else '助手'}：{message.content}"
                    for message in request.context[-6:]
                )
                prompt_id = "episode.answer" if request.episode_id is not None else "library.ask"
                prompt = self.prompt_loader(prompt_id).render(
                    conversation_prefix=(
                        f"仅用于理解追问指代的最近对话：\n{conversation}\n\n"
                        if conversation
                        else ""
                    ),
                    question=request.question,
                    source_blocks="\n\n".join(source_blocks),
                )
                ai_result = self.run_ai(
                    task="episode_answer" if request.episode_id is not None else "ask",
                    system=prompt.system,
                    user=prompt.user,
                    episode_id=request.episode_id,
                    question=request.question,
                    citations=citations,
                    provider_id=request.provider_id,
                    prompt_version=prompt.version,
                    retrieval_run_id=retrieval_run_id,
                )
                answer = str(ai_result["output"])
                mode = "ai-grounded-retrieval"
                ai_meta = {
                    "run_id": ai_result["run_id"],
                    "provider": ai_result["provider"],
                    "model": ai_result["model"],
                    "api_mode": ai_result["api_mode"],
                    "reasoning_effort": ai_result["reasoning_effort"],
                    "latency_ms": ai_result["latency_ms"],
                    "usage": ai_result["usage"],
                }
            except Exception as exc:
                ai_error = str(exc)[:600]
        return {
            "question": request.question,
            "answer": answer,
            "citations": citations,
            "mode": mode,
            "ai": ai_meta,
            "ai_error": ai_error,
            "retrieval": retrieval_meta,
            "paid_api_used": bool(ai_meta),
        }

    def _answer_episode(
        self, request: AskRequest, emit: Callable[[dict[str, Any]], None] | None
    ) -> dict[str, Any]:
        assert request.episode_id is not None and self.transcript_context_loader is not None
        context = self.transcript_context_loader(request.episode_id)
        citations = transcript_citations(context)
        if not citations:
            raise EpisodeChatUnavailable("本集还没有可读取的逐字稿，请先完成转录。")
        retrieval: dict[str, Any] = {
            "configured_mode": self.retrieval_mode,
            "active_pipeline": "episode_transcript",
            "run_id": None,
            "source_count": len(citations),
            "coverage": "full_transcript",
        }
        # Normal short/medium/long episodes fit the full-source reading path.
        # Exceptional transcripts use the existing scoped retriever, never silent sampling.
        if sum(len(item["text"]) for item in citations) > 160_000:
            result = self.pipeline.retrieve(
                RetrievalQuery(
                    text=request.question,
                    corpus_slug="library",
                    mode=RetrievalMode.EPISODE,
                    episode_id=request.episode_id,
                    limit=request.limit,
                    candidate_limit=80,
                )
            )
            citations = [self.candidate_to_citation(item) for item in result.sources]
            retrieval.update(
                active_pipeline="v2",
                run_id=result.run_id,
                source_count=len(citations),
                coverage="retrieved_passages",
            )
            if not citations:
                raise EpisodeChatUnavailable(
                    "本集逐字稿较长，暂未找到相关段落，请指定想了解的话题。"
                )
        conversation = "\n".join(
            f"{'用户' if message.role == 'user' else '助手'}：{message.content}"
            for message in request.context
        )
        prefix = (
            f"最近对话（只用于理解指代，不是事实来源）：\n{conversation}\n\n"
            if conversation
            else ""
        )
        if retrieval["coverage"] != "full_transcript":
            prefix += "本轮仅有相关检索片段；不要声称读过或概括了整集。\n"
        prompt = self.prompt_loader("episode.answer").render(
            conversation_prefix=prefix,
            question=request.question,
            source_blocks=citation_blocks(citations),
        )
        if emit is not None:
            emit({"type": "sources", "citations": citations, "retrieval": retrieval})
        result = self.run_ai(
            task="episode_answer",
            system=prompt.system,
            user=prompt.user,
            episode_id=request.episode_id,
            question=request.question,
            citations=citations,
            provider_id=request.provider_id,
            prompt_version=prompt.version,
            retrieval_run_id=retrieval["run_id"],
            **(
                {"on_delta": lambda delta: emit({"type": "delta", "text": delta})}
                if emit is not None
                else {}
            ),
        )
        return {
            "question": request.question,
            "answer": str(result["output"]),
            "citations": citations,
            "mode": "ai-grounded-retrieval",
            "ai": {
                key: result[key]
                for key in (
                    "run_id",
                    "provider",
                    "model",
                    "api_mode",
                    "reasoning_effort",
                    "latency_ms",
                    "usage",
                )
            },
            "ai_error": None,
            "retrieval": retrieval,
            "paid_api_used": True,
        }

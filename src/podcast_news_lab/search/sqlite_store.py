from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import UTC, datetime

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.readability import readable_episode_sql
from podcast_news_lab.accounts.visibility import visible_episode_sql
from podcast_news_lab.db import Database
from podcast_news_lab.search.contracts import RetrievalQuery, TranscriptCandidate
from podcast_news_lab.search.pipeline import query_terms


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


class SQLiteSearchStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def retrieve(
        self,
        query: RetrievalQuery,
        normalized_query: str,
    ) -> list[TranscriptCandidate]:
        corpus_id = self._corpus_id(query.corpus_slug)
        terms = query_terms(normalized_query)
        if not terms:
            terms = [normalized_query.casefold()]
        try:
            rows = self._fts_rows(query, corpus_id, terms)
            if rows:
                return [self._candidate(row, lexical_score=-float(row["fts_rank"])) for row in rows]
        except sqlite3.OperationalError:
            pass
        return self._like_candidates(query, corpus_id, terms)

    def corpus_stats(self) -> list[dict[str, object]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT corpus.slug, corpus.name, corpus.scope, corpus.enabled,
                       COUNT(DISTINCT membership.episode_id) AS episode_count,
                       COUNT(DISTINCT CASE
                           WHEN membership.processing_status='SEARCHABLE'
                           THEN membership.episode_id
                       END) AS searchable_episode_count,
                       COUNT(DISTINCT chunk.id) AS chunk_count
                FROM search_corpora corpus
                LEFT JOIN corpus_episode_memberships membership
                    ON membership.corpus_id=corpus.id
                LEFT JOIN transcript_chunks chunk ON chunk.episode_id=membership.episode_id
                GROUP BY corpus.id
                ORDER BY corpus.id
                """
            ).fetchall()
        return [
            {
                **dict(row),
                "enabled": bool(row["enabled"]),
                "episode_count": int(row["episode_count"] or 0),
                "searchable_episode_count": int(row["searchable_episode_count"] or 0),
                "chunk_count": int(row["chunk_count"] or 0),
            }
            for row in rows
        ]

    def start_run(
        self,
        query: RetrievalQuery,
        normalized_query: str,
        *,
        retrieval_mode: str,
        semantic_ran: bool,
        reranker_ran: bool,
    ) -> str:
        run_id = uuid.uuid4().hex
        corpus_id = self._corpus_id(query.corpus_slug)
        with self.database.transaction() as connection:
            connection.execute(
                """
                INSERT INTO retrieval_runs(
                    id, query, normalized_query, corpus_id, episode_id, mode,
                    status, requested_limit, candidate_limit, retrieval_mode,
                    semantic_ran, reranker_ran, started_at, metadata_json, user_id
                ) VALUES (?, ?, ?, ?, ?, ?, 'RUNNING', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    run_id,
                    query.text,
                    normalized_query,
                    corpus_id,
                    query.episode_id,
                    query.mode.value,
                    query.limit,
                    query.candidate_limit,
                    retrieval_mode,
                    int(semantic_ran),
                    int(reranker_ran),
                    _now_iso(),
                    json.dumps({"schema_version": "retrieval-run-v1"}),
                    current_user_id(),
                ),
            )
        return run_id

    def complete_run(
        self,
        run_id: str,
        candidates: list[TranscriptCandidate],
        sources: list[TranscriptCandidate],
        *,
        latency_ms: int,
    ) -> None:
        selected_ranks = {candidate.identity: rank for rank, candidate in enumerate(sources, 1)}
        with self.database.transaction() as connection:
            connection.executemany(
                """
                INSERT INTO retrieval_candidates(
                    run_id, candidate_order, chunk_id, episode_id, podcast_id,
                    podcast_title, episode_title, start_seconds, end_seconds,
                    speaker, text, source_layer, lexical_score, semantic_score,
                    rerank_score, final_score, final_rank, selected, selection_reason
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        run_id,
                        order,
                        candidate.chunk_id,
                        candidate.episode_id,
                        candidate.podcast_id,
                        candidate.podcast_title,
                        candidate.episode_title,
                        candidate.start_seconds,
                        candidate.end_seconds,
                        candidate.speaker,
                        candidate.text,
                        candidate.source_layer,
                        candidate.lexical_score,
                        candidate.semantic_score,
                        candidate.rerank_score,
                        candidate.final_score,
                        selected_ranks.get(candidate.identity),
                        int(candidate.identity in selected_ranks),
                        (
                            "selected_by_diversity"
                            if candidate.identity in selected_ranks
                            else "outside_limit_or_diversity_cap"
                        ),
                    )
                    for order, candidate in enumerate(candidates, 1)
                ],
            )
            connection.execute(
                """
                UPDATE retrieval_runs
                SET status='SUCCEEDED', finished_at=?, latency_ms=?
                WHERE id=?
                """,
                (_now_iso(), latency_ms, run_id),
            )

    def fail_run(self, run_id: str, error_message: str, *, latency_ms: int) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                """
                UPDATE retrieval_runs
                SET status='FAILED', finished_at=?, latency_ms=?, error_message=?
                WHERE id=?
                """,
                (_now_iso(), latency_ms, error_message[:1000], run_id),
            )

    def _corpus_id(self, slug: str) -> int:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT id FROM search_corpora WHERE slug=? AND enabled=1",
                (slug,),
            ).fetchone()
        if row is None:
            raise ValueError(f"search corpus is unavailable: {slug}")
        return int(row["id"])

    def _fts_rows(
        self,
        query: RetrievalQuery,
        corpus_id: int,
        terms: list[str],
    ) -> list[sqlite3.Row]:
        match_query = " OR ".join(f'"{term.replace(chr(34), chr(34) * 2)}"' for term in terms)
        episode_clause = " AND episode.id=?" if query.episode_id is not None else ""
        params: list[object] = [match_query, corpus_id]
        if query.episode_id is not None:
            params.append(query.episode_id)
        params.append(query.candidate_limit)
        with self.database.connect() as connection:
            return connection.execute(
                f"""
                SELECT chunk.id AS chunk_id, chunk.episode_id, episode.podcast_id,
                       podcast.title AS podcast_title, episode.title AS episode_title,
                       podcast.image_url AS podcast_image_url,
                       chunk.start_seconds, chunk.end_seconds, chunk.speaker,
                       chunk.text, chunk.source_layer,
                       bm25(transcript_chunk_search) AS fts_rank
                FROM transcript_chunk_search
                JOIN transcript_chunks chunk ON chunk.id=transcript_chunk_search.rowid
                JOIN episodes episode ON episode.id=chunk.episode_id
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                JOIN corpus_episode_memberships membership
                    ON membership.episode_id=episode.id
                WHERE transcript_chunk_search MATCH ?
                  AND membership.corpus_id=?
                  AND membership.processing_status='SEARCHABLE'
                  AND (
                      chunk.source_layer='corrected'
                      OR (
                          chunk.source_layer='raw'
                          AND NOT EXISTS(
                              SELECT 1 FROM transcript_chunks preferred
                              WHERE preferred.episode_id=chunk.episode_id
                                AND preferred.source_layer='corrected'
                          )
                      )
                  )
                  AND {visible_episode_sql("episode.id", current_user_id())}
                  AND {readable_episode_sql("episode.id", current_user_id())}
                  {episode_clause}
                ORDER BY fts_rank ASC, episode.published_at DESC, chunk.start_seconds ASC
                LIMIT ?
                """,  # noqa: S608 - only a fixed optional clause is interpolated
                tuple(params),
            ).fetchall()

    def _like_candidates(
        self,
        query: RetrievalQuery,
        corpus_id: int,
        terms: list[str],
    ) -> list[TranscriptCandidate]:
        usable_terms = [term for term in terms if len(term) >= 2][:12]
        if not usable_terms:
            usable_terms = [query.text.strip()]
        term_clause = " OR ".join("lower(chunk.text) LIKE ?" for _ in usable_terms)
        episode_clause = " AND episode.id=?" if query.episode_id is not None else ""
        params: list[object] = [corpus_id, *(f"%{term}%" for term in usable_terms)]
        if query.episode_id is not None:
            params.append(query.episode_id)
        params.append(query.candidate_limit)
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT chunk.id AS chunk_id, chunk.episode_id, episode.podcast_id,
                       podcast.title AS podcast_title, episode.title AS episode_title,
                       podcast.image_url AS podcast_image_url,
                       chunk.start_seconds, chunk.end_seconds, chunk.speaker,
                       chunk.text, chunk.source_layer
                FROM transcript_chunks chunk
                JOIN episodes episode ON episode.id=chunk.episode_id
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                JOIN corpus_episode_memberships membership
                    ON membership.episode_id=episode.id
                WHERE membership.corpus_id=?
                  AND membership.processing_status='SEARCHABLE'
                  AND (
                      chunk.source_layer='corrected'
                      OR (
                          chunk.source_layer='raw'
                          AND NOT EXISTS(
                              SELECT 1 FROM transcript_chunks preferred
                              WHERE preferred.episode_id=chunk.episode_id
                                AND preferred.source_layer='corrected'
                          )
                      )
                  )
                  AND ({term_clause})
                  AND {visible_episode_sql("episode.id", current_user_id())}
                  AND {readable_episode_sql("episode.id", current_user_id())}
                  {episode_clause}
                ORDER BY episode.published_at DESC, chunk.start_seconds ASC
                LIMIT ?
                """,  # noqa: S608 - clauses contain placeholders only
                tuple(params),
            ).fetchall()
        candidates = []
        for row in rows:
            folded = str(row["text"]).casefold()
            score = sum(term in folded for term in usable_terms) / len(usable_terms)
            candidates.append(self._candidate(row, lexical_score=score))
        candidates.sort(
            key=lambda item: (
                -float(item.lexical_score or 0.0),
                item.episode_id,
                item.start_seconds,
            )
        )
        return candidates

    @staticmethod
    def _candidate(row: sqlite3.Row, *, lexical_score: float) -> TranscriptCandidate:
        return TranscriptCandidate(
            chunk_id=int(row["chunk_id"]),
            episode_id=int(row["episode_id"]),
            podcast_id=int(row["podcast_id"]),
            podcast_title=str(row["podcast_title"]),
            episode_title=str(row["episode_title"]),
            podcast_image_url=(
                str(row["podcast_image_url"])
                if row["podcast_image_url"] is not None
                else None
            ),
            start_seconds=float(row["start_seconds"]),
            end_seconds=float(row["end_seconds"]),
            speaker=str(row["speaker"]) if row["speaker"] is not None else None,
            text=str(row["text"]),
            source_layer=str(row["source_layer"]),
            lexical_score=lexical_score,
        )

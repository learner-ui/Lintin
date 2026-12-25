"""Unlock admission for transcript-content reads (ADR 0001 §7, 游客预览补齐).

``visibility`` decides *which* episodes a viewer may know about; this module
decides *whether processed transcript text of a visible episode is readable*:
unprocessed episodes are free, otherwise the viewer needs processing access, an
unlock, a paid charge, or the episode is a published free sample. It is the one
authoritative SQL form of the credits rules; stores embed it so FTS, LIKE
fallbacks, Ask candidates, contexts and previews share the same boundary.
"""

from __future__ import annotations

from typing import Any

from podcast_news_lab.accounts.actor import current_actor

# "Someone completed this episode": corrected transcript (artifact row or its
# searchable chunks) or successful knowledge generation.
_PROCESSED = (
    "(EXISTS (SELECT 1 FROM artifacts corrected_artifact "
    "WHERE corrected_artifact.episode_id={col} "
    "AND corrected_artifact.kind='transcript_corrected' "
    "AND corrected_artifact.status='succeeded') "
    "OR EXISTS (SELECT 1 FROM transcript_chunks corrected_chunks "
    "WHERE corrected_chunks.episode_id={col} "
    "AND corrected_chunks.source_layer='corrected') "
    "OR EXISTS (SELECT 1 FROM ai_runs knowledge "
    "WHERE knowledge.episode_id={col} "
    "AND knowledge.task IN ('knowledge', 'knowledge.reduce') "
    "AND knowledge.status='SUCCEEDED'))"
)

_CHARGED = (
    "(EXISTS (SELECT 1 FROM user_episode_processing_requests request "
    "WHERE request.episode_id={col} AND request.user_id={uid}) "
    "OR EXISTS (SELECT 1 FROM episode_private_access own_access "
    "WHERE own_access.episode_id={col} AND own_access.user_id={uid}) "
    "OR EXISTS (SELECT 1 FROM credit_transactions unlock_entry "
    "WHERE unlock_entry.action_type='read_unlock' "
    "AND unlock_entry.user_id={uid} "
    "AND unlock_entry.reference_id='episode:'||({col})||':unlock') "
    "OR EXISTS (SELECT 1 FROM credit_transactions process_charge "
    "WHERE process_charge.action_type='transcribe_process' "
    "AND process_charge.user_id={uid} "
    "AND process_charge.reference_id LIKE 'episode:'||({col})||':asr:%' "
    "AND NOT EXISTS (SELECT 1 FROM credit_transactions refunded "
    "WHERE refunded.user_id=process_charge.user_id "
    "AND refunded.action_type='manual_adjustment' "
    "AND refunded.reference_id=process_charge.reference_id)))"
)


def readable_episode_sql(episode_column: str, user_id: int) -> str:
    """SQL predicate: transcript text of this episode is readable by this member.

    The user id is an int from the session, never request input. Guests never
    reach these stores (the public surface ships bounded previews instead).
    """

    if not current_actor().hosted:
        return "1=1"
    col = episode_column
    uid = int(user_id)
    unattributed_owner = (
        f"({uid}=1 AND NOT EXISTS (SELECT 1 FROM user_episode_processing_requests "
        f"all_requests WHERE all_requests.episode_id={col}) "
        f"AND NOT EXISTS (SELECT 1 FROM episode_private_access all_access "
        f"WHERE all_access.episode_id={col}) "
        f"AND NOT EXISTS (SELECT 1 FROM credit_transactions all_charges "
        f"WHERE all_charges.action_type='transcribe_process' "
        f"AND all_charges.reference_id LIKE 'episode:'||({col})||':asr:%'))"
    )
    return (
        f"((NOT {_PROCESSED.format(col=col)}) "
        f"OR {_CHARGED.format(col=col, uid=uid)} "
        f"OR EXISTS (SELECT 1 FROM public_episode_samples sample "
        f"WHERE sample.episode_id={col} AND sample.revoked_at IS NULL) "
        f"OR {unattributed_owner})"
    )


def episode_readable(connection: Any, episode_id: int, user_id: int) -> bool:
    row = connection.execute(
        f"SELECT {readable_episode_sql(str(int(episode_id)), user_id)}",  # noqa: S608 - int-only fragment
    ).fetchone()
    return bool(row[0])

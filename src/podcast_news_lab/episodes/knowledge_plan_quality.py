"""Small, candidate-only checks for editorial chapter planning."""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

EDITORIAL_CHAPTER_ROLES = frozenset(
    {
        "news_column",
        "core_question",
        "narrative_stage",
        "substantive_sponsor",
        "substantive_listener",
        "closing_reflection",
    }
)
EDITORIAL_CHAPTER_ROLES_V16 = EDITORIAL_CHAPTER_ROLES | {"substantive_insert"}
EDITORIAL_BOUNDARY_BASES = frozenset(
    {
        "episode_start",
        "section_transition",
        "central_question_change",
        "substantive_insert",
        "closing_shift",
    }
)

# These are labels that name a domain or a show segment without telling the
# listener what changed. The check intentionally stays small: it is a guard
# against empty labels, not a semantic title scorer.
_GENERIC_TITLES = frozenset(
    {
        "商业科技动态",
        "商业科技动态资讯",
        "商业与科技动态",
        "全球商业科技动态",
        "全球商业与科技动态",
        "全球商业与科技动态资讯",
        "行业观察",
        "相关资讯",
        "其他资讯",
        "市场动态",
        "科技新闻",
        "商业新闻",
        "industrynews",
        "marketdynamics",
        "businessandtechnologynews",
        "businessandtechupdates",
    }
)
_TITLE_PUNCTUATION = re.compile(r"[\s\W_]+", re.UNICODE)
_GENERIC_PREFIX = re.compile(
    r"^(?:全球商业(?:与|和)?科技动态(?:资讯|速览)?|商业(?:与|和)?科技动态(?:资讯|速览|快讯)?|"
    r"行业观察|相关资讯|其他资讯|市场动态)\s*[:：、-]"
)


def normalize_title_for_quality(title: str) -> str:
    """Normalize only decoration so the guard remains language agnostic."""

    return _TITLE_PUNCTUATION.sub("", title).casefold()


def title_quality_flags(title: str) -> dict[str, Any]:
    """Return descriptive title flags without pretending to score semantics."""

    if not isinstance(title, str):
        return {
            "generic_only": True,
            "generic_prefix": False,
            "normalized": "",
        }
    normalized = normalize_title_for_quality(title)
    return {
        "generic_only": normalized
        in {normalize_title_for_quality(item) for item in _GENERIC_TITLES},
        "generic_prefix": bool(_GENERIC_PREFIX.match(title.strip())),
        "normalized": normalized,
    }


def validate_editorial_plan_metadata(
    output: Mapping[str, Any],
    *,
    allowed_roles: frozenset[str] = EDITORIAL_CHAPTER_ROLES,
    reject_generic_prefix: bool = False,
) -> list[dict[str, str]]:
    """Validate a versioned internal boundary ledger before source resolution."""

    outline = output.get("outline")
    if not isinstance(outline, list) or not outline:
        raise ValueError("Editorial plan requires a nonempty outline")
    metadata: list[dict[str, str]] = []
    for index, chapter in enumerate(outline):
        if not isinstance(chapter, Mapping):
            raise ValueError("Editorial plan chapters must be objects")
        role = chapter.get("chapter_role")
        basis = chapter.get("boundary_basis")
        reason = chapter.get("boundary_reason")
        if role not in allowed_roles:
            raise ValueError(f"Editorial plan chapter {index} has an invalid chapter_role")
        if basis not in EDITORIAL_BOUNDARY_BASES:
            raise ValueError(f"Editorial plan chapter {index} has an invalid boundary_basis")
        if index > 0 and basis == "episode_start":
            raise ValueError("Only the first editorial chapter may use episode_start")
        if not isinstance(reason, str) or not 8 <= len(reason.strip()) <= 240:
            raise ValueError(
                f"Editorial plan chapter {index} needs a concise boundary_reason"
            )
        flags = title_quality_flags(chapter.get("title"))
        if flags["generic_only"] or (
            reject_generic_prefix and flags["generic_prefix"]
        ):
            raise ValueError(f"Editorial plan chapter {index} has a generic title")
        metadata.append(
            {
                "chapter_role": role,
                "boundary_basis": basis,
                "boundary_reason": reason.strip(),
            }
        )
    return metadata


def validate_editorial_plan_metadata_v16(output: Mapping[str, Any]) -> list[dict[str, str]]:
    """Apply v16's substantive-insert role and concrete-title checks."""

    return validate_editorial_plan_metadata(
        output,
        allowed_roles=EDITORIAL_CHAPTER_ROLES_V16,
        reject_generic_prefix=True,
    )

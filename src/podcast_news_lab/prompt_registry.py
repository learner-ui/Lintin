"""Compatibility imports for the task-owned prompt package."""

from .prompts import (
    PromptDefinition,
    RenderedPrompt,
    episode_knowledge_language_instructions,
    get_prompt,
    transcript_cleanup_language_instructions,
)
from .prompts.registry import _DEFAULT_VERSIONS, _PROMPTS

__all__ = [
    "_DEFAULT_VERSIONS",
    "_PROMPTS",
    "PromptDefinition",
    "RenderedPrompt",
    "episode_knowledge_language_instructions",
    "get_prompt",
    "transcript_cleanup_language_instructions",
]

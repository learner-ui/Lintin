from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from string import Formatter


@dataclass(frozen=True)
class RenderedPrompt:
    prompt_id: str
    version: str
    system: str
    user: str


@dataclass(frozen=True)
class PromptDefinition:
    prompt_id: str
    version: str
    input_schema: str
    output_schema: str
    system_template: str
    user_template: str
    constraints: tuple[str, ...]
    changelog: str

    @staticmethod
    def _format_template(template: str, values: Mapping[str, str]) -> str:
        """Replace named placeholders without interpreting JSON example braces."""

        rendered = template
        for field_name in {
            field_name
            for _, field_name, _, _ in Formatter().parse(template)
            if field_name and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", field_name)
        }:
            rendered = rendered.replace("{" + field_name + "}", values[field_name])
        return rendered

    def render(self, **values: str) -> RenderedPrompt:
        required = {
            field_name
            for template in (self.system_template, self.user_template)
            for _, field_name, _, _ in Formatter().parse(template)
            if field_name and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", field_name)
        }
        missing = sorted(required.difference(values))
        unexpected = sorted(set(values).difference(required))
        if missing or unexpected:
            details = []
            if missing:
                details.append(f"missing: {', '.join(missing)}")
            if unexpected:
                details.append(f"unexpected: {', '.join(unexpected)}")
            raise ValueError(f"Invalid values for {self.prompt_id}: {'; '.join(details)}")
        return RenderedPrompt(
            prompt_id=self.prompt_id,
            version=self.version,
            system=self._format_template(self.system_template, values),
            user=self._format_template(self.user_template, values),
        )

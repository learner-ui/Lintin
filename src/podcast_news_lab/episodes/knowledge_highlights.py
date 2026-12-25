"""Keep highlight reading text separate from its exact original source passage."""

import re
from collections.abc import Mapping, Sequence
from functools import cache
from typing import Any

from podcast_news_lab.transcript_cleanup_rules import (
    _punctuation_change_is_lossless,
    normalize_cleanup_candidate,
)

_LAYOUT = re.compile(r"[\s，。！？、；：:,.!?…—（）()【】《》「」『』“”\"'‘’]")


def _highlight_punctuation_is_lossless(source: str, target: str) -> bool:
    # Cleanup's comparison folds the separator and adjacent spaces together.
    # Quotes additionally keep English word boundaries: removing a comma may
    # leave a space, but may never turn "become, you" into "becomeyou".
    words = r"[A-Za-z]+(?:['’][A-Za-z]+)*"
    source_words = re.findall(words, source.replace("’", "'"))
    target_words = re.findall(words, target.replace("’", "'"))
    return source_words == target_words and _punctuation_change_is_lossless(
        re.sub(r"\s+", "", source),
        re.sub(r"\s+", "", target),
    )


def highlight_quote_between(
    start: Any,
    end: Any,
    rows: Sequence[Mapping[str, Any]],
) -> str:
    """Select exact start/end words even when ASR omitted sentence punctuation."""
    if not all(isinstance(value, str) and value.strip() for value in (start, end)):
        raise ValueError("Highlight needs exact source start and end anchors")
    source = " ".join(normalize_cleanup_candidate(str(row["text"])) for row in rows)
    positions = [i for i, char in enumerate(source) if not _LAYOUT.fullmatch(char)]
    key = "".join(source[i] for i in positions)
    first, last = _LAYOUT.sub("", start), _LAYOUT.sub("", end)
    left = key.find(first)
    right = key.find(last, left) if left >= 0 else -1
    if (
        not first
        or not last
        or left < 0
        or right < 0
        or key.find(first, left + 1) >= 0
        or key.find(last, right + 1) >= 0
    ):
        raise ValueError("Highlight anchors must uniquely match the consecutive original source")
    begin, stop = positions[left], positions[right + len(last) - 1] + 1
    while stop < len(source) and _LAYOUT.fullmatch(source[stop]):
        stop += 1
    return source[begin:stop].strip()


def punctuate_highlight_candidate(text: str, edits: Any) -> str:
    """Apply separator-only edits after unique source anchors, never retype words."""
    if not isinstance(edits, list):
        raise ValueError("Highlight punctuation edits must be an array")
    original = text
    for edit in edits:
        if not isinstance(edit, Mapping) or set(edit) != {"after", "mark"}:
            raise ValueError("Punctuation edit requires after and mark")
        anchor, mark = edit["after"], edit["mark"]
        if (
            not isinstance(anchor, str)
            or not anchor
            or text.count(anchor) != 1
            or not isinstance(mark, str)
            or len(mark) > 3
            or any(not _LAYOUT.fullmatch(c) for c in mark)
        ):
            raise ValueError("Punctuation needs a unique exact source anchor and separator")
        # Models sometimes include the separator in the anchor itself ("一。")
        # even though the operation names the words before it. Resolve the same
        # position, then replace the complete separator run exactly once.
        start = text.index(anchor) + len(anchor)
        while start > 0 and _LAYOUT.fullmatch(text[start - 1]):
            start -= 1
        end = start
        while end < len(text) and _LAYOUT.fullmatch(text[end]):
            end += 1
        if (
            start > 0
            and end < len(text)
            and re.fullmatch(r"[A-Za-z0-9]", text[start - 1])
            and re.fullmatch(r"[A-Za-z0-9]", text[end])
            and (not mark or not mark[-1].isspace())
        ):
            # Removing a sentence separator must not concatenate English words.
            mark += " "
        text = text[:start] + mark + text[end:]
    if not _highlight_punctuation_is_lossless(original, text):
        raise ValueError("Punctuation edits change source words or numeric meaning")
    return text


def clean_highlight_display(text: str, edits: Any) -> tuple[str, list[dict[str, Any]]]:
    """Replay small, explicit speech edits on a display copy, never on evidence.

    Each audit offset addresses the text immediately before that operation.
    The separate display_span continues to address immutable source units.
    """
    if not isinstance(edits, list):
        raise ValueError("Highlight cleanup edits must be an array")
    audit = []
    fillers = {"uh", "um", "er", "erm", "you know", "i mean", "like", "嗯", "呃", "啊"}
    for edit in edits:
        if not isinstance(edit, Mapping) or set(edit) - {"source", "target", "kind", "occurrence"}:
            raise ValueError("Highlight cleanup needs source, target, kind and optional occurrence")
        source, target, kind = edit.get("source"), edit.get("target"), edit.get("kind")
        if not isinstance(source, str) or not source or not isinstance(target, str):
            raise ValueError("Highlight cleanup needs exact source and target strings")
        positions = [match.start() for match in re.finditer(re.escape(source), text)]
        occurrence = edit.get("occurrence", 1)
        if (
            type(occurrence) is not int
            or not 1 <= occurrence <= len(positions)
            or (len(positions) > 1 and "occurrence" not in edit)
        ):
            raise ValueError("Highlight cleanup source must match uniquely or specify occurrence")
        start = positions[occurrence - 1]
        end = start + len(source)
        if (
            source[0].isascii()
            and source[0].isalpha()
            and start
            and text[start - 1].isascii()
            and text[start - 1].isalpha()
        ) or (
            source[-1].isascii()
            and source[-1].isalpha()
            and end < len(text)
            and text[end].isascii()
            and text[end].isalpha()
        ):
            raise ValueError("Highlight cleanup cannot remove part of an English word")
        source_key, target_key = _LAYOUT.sub("", source), _LAYOUT.sub("", target)
        if kind == "filler":
            words = re.sub(r"[^A-Za-z\u3400-\u9fff]+", " ", source).strip().lower()
            allowed = words in fillers and not target_key and not re.search(r"[0-9%‰+−]", source)
        elif kind == "repetition":
            protected = re.search(r"[0-9零一二三四五六七八九十百千万亿]|不|没|未|无", source_key)
            protected_word = target_key.lower() in {
                "not",
                "no",
                "never",
                "only",
                "may",
                "might",
                "must",
            }
            allowed = (
                bool(target_key)
                and not protected
                and not protected_word
                and source_key in (target_key * 2, target_key * 3)
            )
        elif kind == "word_boundary":
            allowed = (
                source_key == target_key
                and bool(re.fullmatch(r"[A-Z]{2,8}", target))
                and source != target
                and any(c.isspace() for c in source)
            )
        else:
            allowed = False
        if not allowed:
            raise ValueError(
                "Highlight cleanup may only remove fillers/repeated words or join acronym fragments"
            )
        # Join neighboring English words with a space, never into a new word.
        replacement = target
        if (
            not replacement
            and start
            and end < len(text)
            and text[start - 1].isalnum()
            and text[end].isalnum()
            and (text[start - 1].isascii() or text[end].isascii())
        ):
            replacement = " "
        text = text[:start] + replacement + text[end:]
        audit.append({**dict(edit), "start_character": start, "end_character": end})
    return normalize_cleanup_candidate(text), audit


def render_highlight_quote(
    item: Mapping[str, Any],
    rows: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Keep exact source selection, with a separately replayable reading display."""
    selected = select_highlight_quote(item["quote"], rows)
    if item.get("display_mode") == "faithful_edit":
        display = item.get("display_quote")
        if not isinstance(display, str) or not 12 <= len("".join(display.split())) <= 800:
            raise ValueError("Highlight reading text needs a complete, nonempty thought")
        display = normalize_cleanup_candidate(display)
        selected["text"] = display
        # This records the editorial rendition, not a claim of machine-proven
        # semantic equivalence. Exact quote/span validation above stays intact.
        selected["display_rendition"] = {
            "version": "highlight-faithful-display-v1",
            "kind": "faithful_edit",
            "input_quote": normalize_cleanup_candidate(item["quote"]),
            "text": display,
        }
        return selected
    if "display_quote" in item:
        display, audit = validate_highlight_display(selected["text"], item["display_quote"])
        selected["text"] = display
        selected["display_cleanup"] = {
            "version": "highlight-speech-display-v2",
            "input_quote": normalize_cleanup_candidate(item["quote"]),
            "edits": audit,
        }
        return selected
    if "cleanup_edits" not in item:
        return selected
    cleaned, audit = clean_highlight_display(selected["text"], item["cleanup_edits"])
    punctuation = item.get("punctuation_edits", [])
    cleaned = punctuate_highlight_candidate(cleaned, punctuation)
    if len("".join(cleaned.split())) < 12:
        raise ValueError("Highlight cleanup removed the complete thought")
    selected["text"] = cleaned
    selected["display_cleanup"] = {
        "version": "highlight-speech-cleanup-v1",
        "input_quote": normalize_cleanup_candidate(item["quote"]),
        "edits": audit,
        "punctuation_edits": punctuation,
    }
    return selected


def validate_highlight_display(source: str, display: Any) -> tuple[str, list[dict[str, Any]]]:
    """Accept speech cleanup, not arbitrary paraphrases, by comparing original tokens."""
    if not isinstance(display, str) or len("".join(display.split())) < 12:
        raise ValueError("Highlight display needs a complete source thought")
    source, display = normalize_cleanup_candidate(source), normalize_cleanup_candidate(display)
    pattern = r"[A-Za-z]+(?:['’][A-Za-z]+)*|\d+(?:\.\d+)*|[\u3400-\u9fff]|[%‰+−-]"
    original = list(re.finditer(pattern, source))
    rendered = list(re.finditer(pattern, display))
    if any(_LAYOUT.sub("", re.sub(pattern, "", value)) for value in (source, display)):
        raise ValueError("Highlight display contains unsupported lexical symbols")
    left = [m.group().replace("’", "'").lower() for m in original]
    right = [m.group().replace("’", "'").lower() for m in rendered]
    fillers = {"uh", "um", "er", "erm", "like", "嗯", "呃", "啊", "呀", "哦"}
    removable_pairs = {("you", "know"), ("i", "mean"), ("哎", "呀")}
    protected = {
        "no",
        "not",
        "never",
        "only",
        "may",
        "might",
        "must",
        "不",
        "没",
        "未",
        "无",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
    }

    @cache
    def align(i: int, j: int):
        if i == len(left):
            return () if j == len(right) else None
        # Equal tokens can also begin a removable phrase ("you know, you").
        # Explore only legal edits instead of accepting an arbitrary diff alignment.
        options = []
        if j < len(right) and left[i] == right[j]:
            options.append((i + 1, j + 1, None))
        if left[i] in fillers:
            options.append((i + 1, j, "filler"))
        if tuple(left[i : i + 2]) in removable_pairs:
            options.append((i + 2, j, "filler"))
        for count in range(1, min(5, len(left) - i) + 1):
            part = left[i : i + count]
            if (
                not any(
                    t in protected or re.search(r"\d|[零一二三四五六七八九十百千万亿]", t)
                    for t in part
                )
                and left[i + count : i + count * 2] == part
            ):
                options.append((i + count, j, "repetition"))
            if j < len(right):
                raw_added = rendered[j].group()
                if (
                    count > 1
                    and re.fullmatch(r"[A-Z]{2,8}", raw_added)
                    and "".join(m.group() for m in original[i : i + count]) == raw_added
                ):
                    options.append((i + count, j + 1, "word_boundary"))
        for stop, target_stop, kind in options:
            rest = align(stop, target_stop)
            if rest is not None:
                return (((i, stop, j, target_stop, kind),) if kind else ()) + rest
        return None

    changes = align(0, 0)
    if changes is None:
        raise ValueError(
            "Highlight display changes source words; only fillers, immediate repetitions "
            "and acronym spaces may change. Keep all other words and their order."
        )
    audit = [
        {
            "kind": kind,
            "source": left[i:stop],
            "target": right[j:target_stop],
            "start_character": original[i].start(),
            "end_character": original[stop - 1].end(),
        }
        for i, stop, j, target_stop, kind in changes
    ]
    return display, audit


def clean_selected_highlight_display(quote: str) -> str:
    """Remove unambiguous speech noise after exact source selection, not prose.

    Keep hedges, conjunctions, discourse emphasis and context-sensitive 'like'.
    The same token validator used for model display edits audits this result.
    """
    text = normalize_cleanup_candidate(quote)
    text = re.sub(r"\b(?:uh|um|er|erm)\b[,，]?\s*", "", text, flags=re.IGNORECASE)
    # Only parenthetical occurrences; 'you know the answer' is a real assertion.
    text = re.sub(r",\s*you know\s*,\s*", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"(^|[，,；;。.!?！？“\" ])(?:嗯|呃|哎呀)[，, ]*", r"\1", text)
    text = re.sub(r"\b(to|the|a|an|I|we|you)\b[ ,]+\1\b", r"\1", text, flags=re.IGNORECASE)
    # Restricted to obvious stutters. 人人/慢慢 and repeated numbers are meaningful.
    text = re.sub(r"(就是|我|你|他|它|才)\1+(?!们)", r"\1", text)
    acronyms = {"AI", "API", "CEO", "CTO", "CFO", "PC", "LLM", "GPU", "CPU", "SDK"}
    text = re.sub(r"\b(?:[A-Z]{1,3} +){1,4}[A-Z]{1,3}\b",
                  lambda match: (match.group().replace(" ", "")
                                 if match.group().replace(" ", "") in acronyms else match.group()),
                  text)
    text = re.sub(r"([，,])(?:\s*[，,])+", r"\1", text)
    # Boundary extraction can retain the closing quote of an omitted introduction.
    for opening, closing in (("“", "”"), ("‘", "’"), ("「", "」"), ("『", "』")):
        if text.count(closing) > text.count(opening) and text.endswith(closing):
            text = text[:-1]
        if text.count(opening) > text.count(closing) and text.startswith(opening):
            text = text[1:]
    text = normalize_cleanup_candidate(text)
    if text and text[0].isascii() and text[0].islower():
        text = text[0].upper() + text[1:]
    return validate_highlight_display(quote, text)[0]


def highlight_quote_candidates(
    rows: Sequence[Mapping[str, Any]], *, sentences_only: bool = False,
) -> list[dict[str, Any]]:
    """Offer original sentence/clause boundaries to the existing source editor.

    These are selection options, never a truncation of generated content. Full
    context remains in the packet and the editor chooses a standalone thought.
    """
    text = " ".join(normalize_cleanup_candidate(str(row["text"])) for row in rows)
    boundaries = {0, len(text)}
    for match in re.finditer(r"[，。！？；!?;]|(?<!\d)[,.](?!\d)", text):
        boundaries.add(match.end())
    cuts = sorted(boundaries)
    candidates = []
    seen = set()
    for left, start in enumerate(cuts[:-1]):
        for end in cuts[left + 1 : left + 7]:
            quote = text[start:end].strip()
            if sentences_only:
                body = quote.rstrip(" \t\n。！？.!?；;\"'”’」』")
                sentence_stops = list(re.finditer(r"[。！？!?]|(?<!\d)\.(?!\d)", body))
                # Do not join complete neighboring sentences merely to reach
                # a length target; options still include clauses of run-on ASR.
                if sentence_stops or not re.search(r"[。！？.!?；;][\"'”’」』]*$", quote):
                    continue
            cjk = len(re.findall(r"[\u3400-\u9fff]", quote)) > 5
            size = len("".join(quote.split())) if cjk else len(quote.split())
            if size < (12 if cjk else 4 if sentences_only else 6):
                continue
            if size > (85 if cjk else 40):
                break
            if quote in seen:
                continue
            try:
                selected = select_highlight_quote(quote, rows)
            except ValueError:
                continue
            seen.add(quote)
            indices = [
                rows[part["unit_index"]]["source_index"] for part in selected["display_span"]
            ]
            candidates.append(
                {
                    "quote_id": f"q{len(candidates)}",
                    "text": quote,
                    "source_indices": indices,
                    "characters" if cjk else "words": size,
                }
            )
    return candidates


def select_highlight_quote(
    quote: Any,
    rows: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Resolve one contiguous lexical passage; only punctuation may be restored.

    Full rows remain untouched. Offsets index Unicode code points in each raw
    row's text, before whitespace normalization, with an exclusive end.
    """
    if not isinstance(quote, str) or not 12 <= len("".join(quote.split())) <= 800:
        raise ValueError("Highlight quote needs 12 to 800 nonspace source characters")
    quote = normalize_cleanup_candidate(quote)
    source = " ".join(normalize_cleanup_candidate(str(row["text"])) for row in rows)
    positions = [i for i, char in enumerate(source) if not _LAYOUT.fullmatch(char)]
    key = "".join(source[i] for i in positions)
    needle = _LAYOUT.sub("", quote)
    offset = key.find(needle)
    if not needle or offset < 0:
        raise ValueError("Highlight quote is not a contiguous passage of its selected source")
    if key.find(needle, offset + 1) >= 0:
        raise ValueError("Highlight quote is ambiguous within its selected source")
    start, end = positions[offset], positions[offset + len(needle) - 1] + 1
    excerpt = source[start:end]
    if not _highlight_punctuation_is_lossless(excerpt, quote):
        raise ValueError("Highlight quote changes source words, numbers or their meaning")
    # Matching ignores ASR whitespace, but evidence units retain it. Map the
    # lexical match back to those exact unit strings instead of normalized text.
    original = " ".join(str(row["text"]) for row in rows)
    original_positions = [i for i, char in enumerate(original) if not _LAYOUT.fullmatch(char)]
    start = original_positions[offset]
    end = original_positions[offset + len(needle) - 1] + 1
    cursor = 0
    span = []
    for index, row in enumerate(rows):
        text = str(row["text"])
        stop = cursor + len(text)
        if start < stop and end > cursor:
            span.append(
                {
                    "unit_index": index,
                    "start_character": max(0, start - cursor),
                    "end_character": min(len(text), end - cursor),
                }
            )
        cursor = stop + 1
    return {
        "text": quote,
        "source_quote": excerpt,
        "display_span": span,
        "display_unit_index": span[0]["unit_index"],
    }

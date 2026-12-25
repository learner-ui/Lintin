"""Safe show-notes HTML and compact episode text projections."""

from __future__ import annotations

import html
import re
from html.parser import HTMLParser
from urllib.parse import urlsplit, urlunsplit


class _TextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []

    def handle_data(self, data: str) -> None:
        text = " ".join(data.split())
        if text:
            self.parts.append(text)


def plain_text(value: str | None) -> str:
    parser = _TextExtractor()
    parser.feed(html.unescape(value or ""))
    return " ".join(parser.parts)


_PARAGRAPH_TAGS = frozenset(
    {"address", "blockquote", "br", "dd", "div", "dl", "dt", "figcaption", "figure", "h1",
     "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre", "section", "table", "tr", "ul"}
)  # fmt: skip


class _ParagraphExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.lines: list[list[str]] = [[]]

    def _break(self) -> None:
        if self.lines[-1]:
            self.lines.append([])

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _PARAGRAPH_TAGS:
            self._break()

    def handle_endtag(self, tag: str) -> None:
        if tag in _PARAGRAPH_TAGS:
            self._break()

    def handle_data(self, data: str) -> None:
        # A plain-text description keeps its own line breaks.
        for index, line in enumerate(data.split("\n")):
            if index:
                self._break()
            self.lines[-1].append(line)


def paragraph_text(value: str | None) -> str:
    """Readable text with one line per paragraph, list item or line break.

    Inline markup joins without adding spaces, so ``<b>早</b>咖啡`` stays ``早咖啡``.
    """
    parser = _ParagraphExtractor()
    parser.feed(html.unescape(value or ""))
    parser.close()
    lines = (" ".join("".join(parts).split()) for parts in parser.lines)
    return "\n".join(line for line in lines if line)


_URL_PATTERN = r"https?://[A-Z0-9._~:/?#\[\]@!$&'*+,;=%-]+"
_URL = re.compile(_URL_PATTERN, re.IGNORECASE)
_LABELED_URL = re.compile(
    rf"(?P<label>[^。！？；：，\n<>]{{2,}}?)(?P<punctuation>[。！？]?)[（(](?P<url>{_URL_PATTERN})[）)]",
    re.IGNORECASE,
)
_SPLIT_GENERIC_LINK = re.compile(
    r'(?P<prior>[^<>。！？；：，]{2,36})</p>\s*<p>(?P<open><a href="[^"]+" '
    r'target="_blank" rel="noreferrer noopener">)'
    r"(?P<current>[^<]{2,36}(?:点击链接|查看详情|打开链接))</a>"
)
_DASH_LIST = re.compile(r"(?:<p>\s*-\s*.*?</p>\s*){2,}", re.DOTALL)
_TEXT_REPAIRS = {"企业微信�并发送": "企业微信👇并发送"}
_ALLOWED_TAGS = {
    "a",
    "blockquote",
    "br",
    "em",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "li",
    "ol",
    "p",
    "strong",
    "ul",
}
_BLOCK_TAGS = {"blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ol", "p", "ul"}
_BLOCKED_TAGS = {"embed", "iframe", "math", "object", "script", "style", "svg"}
_HTTPS_IMAGE_UPGRADE_HOSTS = {"imagev2.xmcdn.com"}


def _safe_href(value: str | None) -> str | None:
    candidate = html.unescape(value or "").strip()
    if not re.match(r"^(?:https?://|mailto:)", candidate, re.IGNORECASE):
        return None
    return candidate


def _safe_image_src(value: str | None) -> str | None:
    candidate = html.unescape(value or "").strip()
    try:
        parsed = urlsplit(candidate)
        hostname = (parsed.hostname or "").lower()
        port = parsed.port
    except ValueError:
        return None
    if not hostname or parsed.username is not None or parsed.password is not None:
        return None
    scheme = parsed.scheme.lower()
    if scheme == "http" and hostname in _HTTPS_IMAGE_UPGRADE_HOSTS and port in {None, 80}:
        netloc = hostname if port is None else f"{hostname}:443"
        return urlunsplit(("https", netloc, parsed.path, parsed.query, parsed.fragment))
    if scheme != "https":
        return None
    return candidate


class _ShowNotesSanitizer(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.open_tags: list[tuple[str, str | None]] = []
        self.blocked_depth = 0
        self.source_anchor_depth = 0
        self.has_block = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if self.blocked_depth:
            if tag in _BLOCKED_TAGS:
                self.blocked_depth += 1
            return
        if tag in _BLOCKED_TAGS:
            self.blocked_depth = 1
            return
        if tag == "img":
            attributes = dict(attrs)
            src = _safe_image_src(attributes.get("src"))
            if src:
                alt = html.escape(attributes.get("alt") or "", quote=True)
                self.has_block = True
                self.parts.append(
                    f'<img src="{html.escape(src, quote=True)}" alt="{alt}" '
                    'loading="eager" decoding="async" referrerpolicy="no-referrer">'
                )
            return
        if tag == "a":
            self.source_anchor_depth += 1
            href = _safe_href(dict(attrs).get("href"))
            if href:
                self.parts.append(
                    f'<a href="{html.escape(href, quote=True)}" target="_blank" '
                    'rel="noreferrer noopener">'
                )
                self.open_tags.append((tag, tag))
            else:
                self.open_tags.append((tag, None))
            return
        if tag not in _ALLOWED_TAGS:
            return
        if tag == "br":
            inside_block = any(source_tag in _BLOCK_TAGS for source_tag, _ in self.open_tags)
            self.parts.append("<br>" if inside_block else "\n")
            return
        self.has_block = self.has_block or tag in _BLOCK_TAGS
        self.parts.append(f"<{tag}>")
        self.open_tags.append((tag, tag))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag == "br":
            self.handle_starttag(tag, attrs)
            return
        self.handle_starttag(tag, attrs)
        self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if self.blocked_depth:
            if tag in _BLOCKED_TAGS:
                self.blocked_depth -= 1
            return
        if tag == "a":
            self.source_anchor_depth = max(0, self.source_anchor_depth - 1)
        for index in range(len(self.open_tags) - 1, -1, -1):
            source_tag, output_tag = self.open_tags[index]
            if source_tag != tag:
                continue
            self.open_tags.pop(index)
            if output_tag:
                self.parts.append(f"</{output_tag}>")
            break

    def handle_data(self, data: str) -> None:
        if self.blocked_depth or not data:
            return
        for damaged, repaired in _TEXT_REPAIRS.items():
            data = data.replace(damaged, repaired)
        if self.source_anchor_depth:
            self.parts.append(html.escape(data))
            return
        cursor = 0
        for match in _LABELED_URL.finditer(data):
            prefix = data[cursor : match.start()]
            raw_label = match.group("label")
            if raw_label.strip() in {"打开链接", "查看详情", "点击链接", "请点击链接"}:
                trimmed_prefix = prefix.rstrip()
                if trimmed_prefix.endswith(("，", ",")):
                    boundary = max(trimmed_prefix.rfind(mark) for mark in "。！？；：\n")
                    expansion = trimmed_prefix[boundary + 1 :]
                    if 1 < len(expansion.strip()) <= 36:
                        prefix = prefix[: boundary + 1]
                        raw_label = expansion + raw_label
            self._append_text_with_bare_links(prefix)
            label = raw_label.strip()
            leading = raw_label[: len(raw_label) - len(raw_label.lstrip())]
            trailing = raw_label[len(raw_label.rstrip()) :]
            self.parts.append(html.escape(leading))
            self.parts.append(
                f'<a href="{html.escape(match.group("url"), quote=True)}" target="_blank" '
                f'rel="noreferrer noopener">{html.escape(label)}</a>'
            )
            self.parts.append(html.escape(trailing))
            self.parts.append(html.escape(match.group("punctuation")))
            cursor = match.end()
        self._append_text_with_bare_links(data[cursor:])

    def _append_text_with_bare_links(self, data: str) -> None:
        cursor = 0
        for match in _URL.finditer(data):
            self.parts.append(html.escape(data[cursor : match.start()]))
            matched = match.group(0)
            url = matched.rstrip(".,;:!?，。；：！？)]}）】")
            suffix = matched[len(url) :]
            if url:
                escaped_url = html.escape(url, quote=True)
                self.parts.append(
                    f'<a href="{escaped_url}" target="_blank" '
                    f'rel="noreferrer noopener">{html.escape(url)}</a>'
                )
            self.parts.append(html.escape(suffix))
            cursor = match.end()
        self.parts.append(html.escape(data[cursor:]))

    def render(self) -> str:
        for _, output_tag in reversed(self.open_tags):
            if output_tag:
                self.parts.append(f"</{output_tag}>")
        self.open_tags.clear()
        result = "".join(self.parts).strip()
        result = re.sub(r"<p>\s*(?:<br>\s*)*</p>", "", result)
        result = _SPLIT_GENERIC_LINK.sub(
            lambda match: (
                f"{match.group('open')}{match.group('prior')}{match.group('current')}</a>"
            ),
            result,
        )
        result = re.sub(
            r"<p>\s*(?:<br>\s*)*(<img\b[^>]*>)\s*(?:<br>\s*)*</p>",
            r"\1",
            result,
        )
        result = re.sub(r"(?:<br>\s*)+(?=<img\b)", "", result)
        result = _DASH_LIST.sub(_render_dash_list, result)
        if result and not self.has_block:
            paragraphs = [part.strip() for part in re.split(r"\n\s*\n+", result) if part.strip()]

            def with_line_breaks(text: str) -> str:
                return re.sub(r"\n+", "<br>", text)

            if len(paragraphs) > 1:
                return "".join(f"<p>{with_line_breaks(part)}</p>" for part in paragraphs)
            return f"<p>{with_line_breaks(result)}</p>"
        return result


def _render_dash_list(match: re.Match[str]) -> str:
    items = [
        item.strip()
        for item in re.findall(r"<p>\s*-\s*(.*?)</p>", match.group(0), re.DOTALL)
        if item.strip()
    ]
    return "<ul>" + "".join(f"<li>{item}</li>" for item in items) + "</ul>"


def sanitize_show_notes(value: str | None) -> str:
    parser = _ShowNotesSanitizer()
    parser.feed(value or "")
    parser.close()
    return parser.render()


def truncate_text(value: str, limit: int = 240) -> str:
    value = " ".join(value.split())
    if len(value) <= limit:
        return value
    clipped = value[:limit]
    for punctuation in ("。", "！", "？", ";", "；"):
        boundary = clipped.rfind(punctuation)
        if boundary >= limit // 2:
            return clipped[: boundary + 1]
    return clipped.rstrip() + "…"

"""Smart Reflow book parsers for Folio Reader.

Supports .pdf, .fb2, .epub, .docx, .txt, and .md and converts them into the
Unified Book JSON schema used by Folio's frontend and IndexedDB library.
"""

from __future__ import annotations

import base64
import hashlib
import io
import posixpath
import re
import statistics
import time
import uuid
import xml.etree.ElementTree as ET
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from pypdf import PdfReader

SUPPORTED_EXTENSIONS = {".pdf", ".fb2", ".epub", ".docx", ".txt", ".md"}

COVER_PALETTE = [
    "#8C4A32",  # warm terracotta
    "#4B6B5A",  # literary sage
    "#6B5344",  # walnut espresso
    "#7A4F5B",  # dusty burgundy
    "#3F5B6B",  # slate ink
    "#9A6B38",  # antique ochre
    "#5B526E",  # twilight plum
    "#7C5C42",  # leather cognac
    "#4F6354",  # forest moss
    "#8F4F3E",  # rust brick
]

MAX_COVER_IMAGE_BYTES = 512 * 1024  # 512 KB cap for smooth IndexedDB storage
TARGET_SECTION_WORDS = 2500
MAX_SINGLE_CHAPTER_WORDS = 3500

CHAPTER_HEADING_RE = re.compile(
    r"^(?:"
    r"(?:CHAPTER|Chapter|PART|Part|BOOK|Book|SECTION|Section|ACT|Act|SCENE|Scene|"
    r"PROLOGUE|Prologue|EPILOGUE|Epilogue|INTRODUCTION|Introduction|PREFACE|Preface|"
    r"FOREWORD|Foreword|AFTERWORD|Afterword|ГЛАВА|Глава|ЧАСТЬ|Часть|ПРОЛОГ|Пролог|ЭПИЛОГ|Эпилог)"
    r"(?:\s+[\dIVXLCDMivxlcdm]+)?(?:[\s.:—–-]+.*)?$"
    r"|"
    r"[IVXLCDM]{1,6}(?:\.\s+.{1,80})?$"
    r")"
)

STANDALONE_PAGE_NUM_RE = re.compile(
    r"^(?:"
    r"\d{1,5}"
    r"|[-–—•·]\s*\d{1,5}\s*[-–—•·]"
    r"|(?:page|p\.?|стр\.?)\s*\d{1,5}(?:\s*(?:of|из|/)\s*\d{1,5})?"
    r"|[ivxlcdm]{1,6}"
    r")$",
    re.IGNORECASE,
)

TERMINAL_PUNCT_RE = re.compile(r"""[.!?…]["”’')\]]*$""")
WORD_RE = re.compile(r"[A-Za-zА-Яа-яЁё0-9]+(?:['’\-][A-Za-zА-Яа-яЁё0-9]+)*")


def _strip_ns(tag: str) -> str:
    """Strip XML namespace prefix `{uri}local` -> `local`."""
    if "}" in tag:
        return tag.rsplit("}", 1)[1]
    return tag


_LIGATURE_TABLE = str.maketrans(
    {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\u00a0": " ",
        "\u00ad": "",
    }
)


def _clean_whitespace(text: str) -> str:
    """Normalize spaces, ligatures, and control characters within a paragraph."""
    text = text.translate(_LIGATURE_TABLE)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t\f\v]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    return text.strip()


def _clean_inline(text: str) -> str:
    """Collapse all line breaks, ligatures, and runs of whitespace into single spaces."""
    text = text.translate(_LIGATURE_TABLE)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def _count_words(text: str) -> int:
    return len(WORD_RE.findall(text))


def _pick_cover_color(seed: str) -> str:
    digest = hashlib.sha256(seed.encode("utf-8", errors="ignore")).digest()
    return COVER_PALETTE[digest[0] % len(COVER_PALETTE)]


def _title_from_filename(filename: str) -> str:
    stem = Path(filename).stem
    # Handle double extensions like .fb2.zip
    if stem.lower().endswith(".fb2"):
        stem = stem[:-4]
    cleaned = re.sub(r"[_\-]+", " ", stem).strip()
    return cleaned or "Untitled Book"


def _decode_text_bytes(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "cp1251", "latin-1"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def _make_data_url(raw: bytes, mime: str | None) -> str | None:
    if not raw or len(raw) > MAX_COVER_IMAGE_BYTES:
        return None
    if not mime or not mime.startswith("image/"):
        # Guess from magic bytes
        if raw.startswith(b"\xff\xd8\xff"):
            mime = "image/jpeg"
        elif raw.startswith(b"\x89PNG\r\n\x1a\n"):
            mime = "image/png"
        elif raw.startswith(b"GIF8"):
            mime = "image/gif"
        elif raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
            mime = "image/webp"
        else:
            mime = "image/jpeg"
    b64 = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{b64}"


def _is_heading_line(line: str) -> bool:
    s = line.strip()
    if not s or len(s) > 110:
        return False
    if CHAPTER_HEADING_RE.match(s):
        return True
    return False


def _split_paragraphs_into_sections(
    paragraphs: list[dict[str, str]],
    base_title: str = "Section",
    target_words: int = TARGET_SECTION_WORDS,
) -> list[dict[str, Any]]:
    """Split a long flat list of paragraphs into ~target_words balanced sections."""
    if not paragraphs:
        return []
    sections: list[dict[str, Any]] = []
    current: list[dict[str, str]] = []
    words_in_current = 0

    for para in paragraphs:
        w = _count_words(para["text"])
        if current and words_in_current >= target_words and para["type"] != "heading":
            idx = len(sections) + 1
            sections.append({"title": f"{base_title} {idx}", "paragraphs": current})
            current = []
            words_in_current = 0
        current.append(para)
        words_in_current += w

    if current:
        idx = len(sections) + 1
        title = base_title if not sections else f"{base_title} {idx}"
        sections.append({"title": title, "paragraphs": current})
    return sections


def _normalize_chapters(raw_chapters: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Filter empty chapters, chunk giant single chapters, and assign stable IDs."""
    non_empty: list[dict[str, Any]] = []
    for ch in raw_chapters:
        cleaned_paras: list[dict[str, str]] = []
        for p in ch.get("paragraphs", []):
            txt = _clean_whitespace(p.get("text", ""))
            if not txt:
                continue
            ptype = p.get("type", "paragraph")
            if ptype not in ("heading", "paragraph", "quote"):
                ptype = "paragraph"
            cleaned_paras.append({"type": ptype, "text": txt})
        if cleaned_paras:
            ch_title = _clean_inline(ch.get("title", "")) or f"Chapter {len(non_empty) + 1}"
            non_empty.append({"title": ch_title, "paragraphs": cleaned_paras})

    if not non_empty:
        return []

    # If the entire book ended up in 1 huge chapter, chunk it into ~2500-word sections
    if len(non_empty) == 1:
        total_w = sum(_count_words(p["text"]) for p in non_empty[0]["paragraphs"])
        if total_w > MAX_SINGLE_CHAPTER_WORDS:
            non_empty = _split_paragraphs_into_sections(
                non_empty[0]["paragraphs"],
                base_title="Part",
                target_words=TARGET_SECTION_WORDS,
            )

    final_chapters: list[dict[str, Any]] = []
    for ch_idx, ch in enumerate(non_empty, start=1):
        numbered_paras = []
        for p_idx, p in enumerate(ch["paragraphs"], start=1):
            numbered_paras.append(
                {
                    "id": f"p_{ch_idx}_{p_idx}",
                    "type": p["type"],
                    "text": p["text"],
                }
            )
        final_chapters.append(
            {
                "id": f"ch_{ch_idx}",
                "title": ch["title"],
                "paragraphs": numbered_paras,
            }
        )
    return final_chapters


def _build_book(
    *,
    title: str,
    author: str,
    fmt: str,
    chapters: list[dict[str, Any]],
    cover_image: str | None = None,
) -> dict[str, Any]:
    normalized_chapters = _normalize_chapters(chapters)
    if not normalized_chapters:
        raise ValueError("Could not extract readable text from this file.")

    clean_title = _clean_inline(title) or "Untitled Book"
    clean_author = _clean_inline(author) or "Unknown Author"
    word_count = sum(
        _count_words(p["text"])
        for ch in normalized_chapters
        for p in ch["paragraphs"]
    )
    now_ms = int(time.time() * 1000)

    return {
        "id": f"book_{uuid.uuid4()}",
        "title": clean_title,
        "author": clean_author,
        "format": fmt,
        "coverColor": _pick_cover_color(f"{clean_title}|{clean_author}"),
        "coverImage": cover_image,
        "createdAt": now_ms,
        "lastReadAt": now_ms,
        "wordCount": word_count,
        "isDemo": False,
        "chapters": normalized_chapters,
        "progress": {
            "chapterIndex": 0,
            "paragraphIndex": 0,
            "pageIndex": 0,
            "scrollRatio": 0,
            "percent": 0,
        },
        "bookmarks": [],
    }


# ---------------------------------------------------------------------------
# PDF Parser (Smart Reflow)
# ---------------------------------------------------------------------------


def _normalize_header_sig(line: str) -> str:
    """Normalize a candidate header/footer line by masking digits."""
    s = re.sub(r"\d+", "#", line.strip().lower())
    s = re.sub(r"\s+", " ", s)
    return s


def _extract_pdf_outline(reader: PdfReader) -> list[tuple[str, int]]:
    """Extract flat top-level (title, 0-based page_index) entries from PDF outline."""
    entries: list[tuple[str, int]] = []
    try:
        outline = reader.outline
    except Exception:
        return entries

    if not outline:
        return entries

    for item in outline:
        if isinstance(item, list):
            continue
        try:
            title = _clean_inline(str(getattr(item, "title", "") or ""))
            page_idx = reader.get_destination_page_number(item)
            if title and isinstance(page_idx, int) and page_idx >= 0:
                entries.append((title, page_idx))
        except Exception:
            continue

    # Deduplicate and sort by page_idx while keeping first title per page
    seen_pages: set[int] = set()
    unique: list[tuple[str, int]] = []
    for title, page_idx in sorted(entries, key=lambda x: x[1]):
        if page_idx not in seen_pages:
            seen_pages.add(page_idx)
            unique.append((title, page_idx))
    return unique


def _reflow_pdf_lines_with_lengths(
    page_lines_list: list[list[str]],
    median_line_len: float,
) -> list[dict[str, str]]:
    """Reflow cleaned PDF lines tracking exact previous-line lengths for accurate paragraph breaks."""
    paragraphs: list[dict[str, str]] = []
    buf = ""
    last_line_len = 0

    def flush() -> None:
        nonlocal buf, last_line_len
        text = _clean_inline(buf)
        if text:
            ptype = "heading" if _is_heading_line(text) else "paragraph"
            paragraphs.append({"type": ptype, "text": text})
        buf = ""
        last_line_len = 0

    short_threshold = max(30.0, median_line_len * 0.75)

    for page_lines in page_lines_list:
        for raw_line in page_lines:
            line = raw_line.strip()
            if not line:
                flush()
                continue

            if _is_heading_line(line):
                flush()
                paragraphs.append({"type": "heading", "text": _clean_inline(line)})
                continue

            if (
                4 <= len(line) <= 75
                and line.isupper()
                and any(c.isalpha() for c in line)
                and not line.endswith((",", ";"))
            ):
                flush()
                paragraphs.append({"type": "heading", "text": _clean_inline(line)})
                continue

            if not buf:
                buf = line
                last_line_len = len(line)
                continue

            # Join hyphenated line-break words: "won-" + "derful" -> "wonderful"
            if re.search(r"[A-Za-zА-Яа-яЁё]{2,}-$", buf) and re.match(
                r"^[a-zа-яё]{2,}", line
            ):
                buf = buf[:-1] + line
                last_line_len = len(line)
                continue

            ends_sentence = bool(TERMINAL_PUNCT_RE.search(buf))
            prev_was_short = last_line_len < short_threshold
            starts_new_para_cue = bool(
                re.match(r"^[“\"'«—–]\s*[A-ZА-ЯЁ]", line)
                or (raw_line.startswith(("    ", "\t")) and re.match(r"^[A-ZА-ЯЁ“\"'«]", line))
            )

            if ends_sentence and (prev_was_short or starts_new_para_cue):
                flush()
                buf = line
                last_line_len = len(line)
            else:
                buf = f"{buf} {line}"
                last_line_len = len(line)

        # Page boundary: flush if the page ended cleanly on sentence punctuation
        if buf and TERMINAL_PUNCT_RE.search(buf):
            flush()

    flush()
    return paragraphs


def _split_paragraphs_by_headings(
    paragraphs: list[dict[str, str]],
    default_title: str,
) -> list[dict[str, Any]]:
    """Group paragraphs into chapters whenever a chapter-like heading appears."""
    heading_indices = [
        i
        for i, p in enumerate(paragraphs)
        if p["type"] == "heading" and _is_heading_line(p["text"])
    ]
    if len(heading_indices) < 2:
        return [{"title": default_title, "paragraphs": paragraphs}]

    chapters: list[dict[str, Any]] = []
    if heading_indices[0] > 0:
        preface = paragraphs[: heading_indices[0]]
        if preface:
            chapters.append({"title": "Introduction", "paragraphs": preface})

    for idx_pos, start in enumerate(heading_indices):
        end = heading_indices[idx_pos + 1] if idx_pos + 1 < len(heading_indices) else len(paragraphs)
        ch_title = paragraphs[start]["text"]
        body = paragraphs[start + 1 : end]
        if body:
            chapters.append({"title": ch_title, "paragraphs": body})
        else:
            chapters.append({"title": ch_title, "paragraphs": [paragraphs[start]]})

    return chapters


def parse_pdf(data: bytes, filename: str) -> dict[str, Any]:
    reader = PdfReader(io.BytesIO(data))
    meta = reader.metadata or {}
    title = str(meta.get("/Title") or "").strip() or _title_from_filename(filename)
    author = str(meta.get("/Author") or "").strip() or "Unknown Author"

    raw_pages: list[list[str]] = []
    for page in reader.pages:
        try:
            text = page.extract_text() or ""
        except Exception:
            text = ""
        text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\u00ad", "")
        raw_pages.append(text.split("\n"))

    # 1. Detect repeating running headers and footers across pages
    header_counts: dict[str, int] = {}
    footer_counts: dict[str, int] = {}
    non_empty_pages = 0

    for lines in raw_pages:
        non_empty = [ln.strip() for ln in lines if ln.strip()]
        if not non_empty:
            continue
        non_empty_pages += 1
        for cand in non_empty[:2]:
            if len(cand) <= 100:
                sig = _normalize_header_sig(cand)
                header_counts[sig] = header_counts.get(sig, 0) + 1
        for cand in non_empty[-2:]:
            if len(cand) <= 100:
                sig = _normalize_header_sig(cand)
                footer_counts[sig] = footer_counts.get(sig, 0) + 1

    min_repeat = max(3, int(non_empty_pages * 0.35)) if non_empty_pages >= 4 else 999999
    repeating_headers = {sig for sig, cnt in header_counts.items() if cnt >= min_repeat}
    repeating_footers = {sig for sig, cnt in footer_counts.items() if cnt >= min_repeat}

    # 2. Strip repeating headers/footers and standalone page numbers
    cleaned_pages: list[list[str]] = []
    all_line_lengths: list[int] = []

    for lines in raw_pages:
        # Find indices of first 2 and last 2 non-empty lines
        ne_indices = [i for i, ln in enumerate(lines) if ln.strip()]
        top_set = set(ne_indices[:2])
        bottom_set = set(ne_indices[-2:])
        cleaned: list[str] = []

        for i, raw_ln in enumerate(lines):
            stripped = raw_ln.strip()
            if not stripped:
                cleaned.append("")
                continue
            sig = _normalize_header_sig(stripped)
            if i in top_set and (
                sig in repeating_headers or STANDALONE_PAGE_NUM_RE.match(stripped)
            ):
                continue
            if i in bottom_set and (
                sig in repeating_footers or STANDALONE_PAGE_NUM_RE.match(stripped)
            ):
                continue
            cleaned.append(raw_ln)
            if len(stripped) >= 20:
                all_line_lengths.append(len(stripped))

        cleaned_pages.append(cleaned)

    median_len = statistics.median(all_line_lengths) if all_line_lengths else 65.0

    # 3. Try splitting via PDF Outline if available and meaningful
    outline = _extract_pdf_outline(reader)
    chapters: list[dict[str, Any]] = []

    if len(outline) >= 2:
        if outline[0][1] > 0:
            front_paras = _reflow_pdf_lines_with_lengths(
                cleaned_pages[: outline[0][1]], median_len
            )
            if front_paras:
                chapters.append({"title": "Front Matter", "paragraphs": front_paras})

        for idx, (ch_title, start_page) in enumerate(outline):
            end_page = outline[idx + 1][1] if idx + 1 < len(outline) else len(cleaned_pages)
            if start_page >= len(cleaned_pages):
                continue
            paras = _reflow_pdf_lines_with_lengths(
                cleaned_pages[start_page:end_page], median_len
            )
            if paras:
                chapters.append({"title": ch_title, "paragraphs": paras})

    if not chapters:
        all_paras = _reflow_pdf_lines_with_lengths(cleaned_pages, median_len)
        chapters = _split_paragraphs_by_headings(all_paras, default_title=title)

    return _build_book(title=title, author=author, fmt="pdf", chapters=chapters)


# ---------------------------------------------------------------------------
# FB2 Parser
# ---------------------------------------------------------------------------


def _extract_fb2_text(elem: ET.Element) -> str:
    return _clean_inline("".join(elem.itertext()))


def _parse_fb2_section(
    section: ET.Element,
    chapters: list[dict[str, Any]],
    parent_title: str = "",
) -> None:
    sec_title = ""
    direct_paragraphs: list[dict[str, str]] = []
    child_sections: list[ET.Element] = []

    for child in section:
        tag = _strip_ns(child.tag).lower()
        if tag == "title":
            parts = [_extract_fb2_text(p) for p in child if _extract_fb2_text(p)]
            sec_title = " — ".join(parts) if parts else _extract_fb2_text(child)
        elif tag == "section":
            child_sections.append(child)
        elif tag == "p":
            txt = _extract_fb2_text(child)
            if txt:
                direct_paragraphs.append({"type": "paragraph", "text": txt})
        elif tag == "subtitle":
            txt = _extract_fb2_text(child)
            if txt:
                direct_paragraphs.append({"type": "heading", "text": txt})
        elif tag in ("epigraph", "cite"):
            quote_lines = []
            for sub in child:
                sub_tag = _strip_ns(sub.tag).lower()
                if sub_tag in ("p", "v", "text-author"):
                    t = _extract_fb2_text(sub)
                    if t:
                        quote_lines.append(t)
            qtxt = " — ".join(quote_lines) if quote_lines else _extract_fb2_text(child)
            if qtxt:
                direct_paragraphs.append({"type": "quote", "text": qtxt})
        elif tag == "poem":
            verses = [
                _extract_fb2_text(el)
                for el in child.iter()
                if _strip_ns(el.tag).lower() in ("v", "text-author") and _extract_fb2_text(el)
            ]
            if verses:
                direct_paragraphs.append({"type": "quote", "text": "\n".join(verses)})

    effective_title = sec_title or parent_title

    if child_sections:
        if direct_paragraphs:
            chapters.append(
                {
                    "title": effective_title or f"Chapter {len(chapters) + 1}",
                    "paragraphs": direct_paragraphs,
                }
            )
        for sub_sec in child_sections:
            _parse_fb2_section(sub_sec, chapters, parent_title=effective_title)
    elif direct_paragraphs:
        chapters.append(
            {
                "title": effective_title or f"Chapter {len(chapters) + 1}",
                "paragraphs": direct_paragraphs,
            }
        )


def parse_fb2(data: bytes, filename: str) -> dict[str, Any]:
    # Support .fb2.zip transparently if zipped
    if data[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            fb2_names = [n for n in zf.namelist() if n.lower().endswith(".fb2")]
            if not fb2_names:
                raise ValueError("ZIP archive does not contain an .fb2 file.")
            data = zf.read(fb2_names[0])

    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        decoded = _decode_text_bytes(data)
        # Remove invalid XML declaration encoding mismatch before reparsing
        decoded = re.sub(r"<\?xml[^>]*\?>", "", decoded, count=1).strip()
        root = ET.fromstring(decoded.encode("utf-8"))

    title = ""
    authors: list[str] = []
    cover_href = ""

    # Parse <description>/<title-info>
    for desc in root:
        if _strip_ns(desc.tag).lower() != "description":
            continue
        for info in desc:
            if _strip_ns(info.tag).lower() != "title-info":
                continue
            for item in info:
                tag = _strip_ns(item.tag).lower()
                if tag == "book-title":
                    title = _extract_fb2_text(item)
                elif tag == "author":
                    name_parts: dict[str, str] = {}
                    for part in item:
                        ptag = _strip_ns(part.tag).lower()
                        val = _extract_fb2_text(part)
                        if val:
                            name_parts[ptag] = val
                    full = " ".join(
                        p
                        for p in (
                            name_parts.get("first-name"),
                            name_parts.get("middle-name"),
                            name_parts.get("last-name"),
                        )
                        if p
                    ) or name_parts.get("nickname", "")
                    if full:
                        authors.append(full)
                elif tag == "coverpage":
                    for img in item:
                        if _strip_ns(img.tag).lower() == "image":
                            for k, v in img.attrib.items():
                                if k.lower().endswith("href"):
                                    cover_href = v.lstrip("#")
                                    break

    # Extract cover <binary> if present
    cover_image: str | None = None
    if cover_href:
        for elem in root:
            if _strip_ns(elem.tag).lower() == "binary":
                if elem.attrib.get("id") == cover_href:
                    ctype = elem.attrib.get("content-type", "image/jpeg")
                    raw_b64 = re.sub(r"\s+", "", elem.text or "")
                    try:
                        raw_bytes = base64.b64decode(raw_b64)
                        cover_image = _make_data_url(raw_bytes, ctype)
                    except Exception:
                        cover_image = None
                    break

    # Parse main <body>
    chapters: list[dict[str, Any]] = []
    for elem in root:
        if _strip_ns(elem.tag).lower() != "body":
            continue
        # Skip notes/footnotes secondary bodies
        if elem.attrib.get("name", "").lower() in ("notes", "footnotes", "comments"):
            continue

        body_direct_paras: list[dict[str, str]] = []
        for child in elem:
            ctag = _strip_ns(child.tag).lower()
            if ctag == "section":
                _parse_fb2_section(child, chapters)
            elif ctag == "p":
                txt = _extract_fb2_text(child)
                if txt:
                    body_direct_paras.append({"type": "paragraph", "text": txt})
            elif ctag in ("epigraph", "cite"):
                txt = _extract_fb2_text(child)
                if txt:
                    body_direct_paras.append({"type": "quote", "text": txt})

        if body_direct_paras and not chapters:
            chapters.append({"title": title or "Chapter 1", "paragraphs": body_direct_paras})
        break  # Primary body only

    return _build_book(
        title=title or _title_from_filename(filename),
        author=", ".join(authors) if authors else "Unknown Author",
        fmt="fb2",
        chapters=chapters,
        cover_image=cover_image,
    )


# ---------------------------------------------------------------------------
# EPUB Parser
# ---------------------------------------------------------------------------


class _HtmlBlockExtractor(HTMLParser):
    """Lightweight HTML/XHTML extractor yielding heading/paragraph/quote blocks."""

    SKIP_TAGS = {"script", "style", "head", "svg", "noscript"}
    HEADING_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
    QUOTE_TAGS = {"blockquote"}
    PARA_TAGS = {"p", "li", "pre", "dt", "dd"}
    CONTAINER_TAGS = {"div", "section", "article", "aside", "td"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.blocks: list[dict[str, str]] = []
        self.page_title: str = ""
        self._skip_depth = 0
        self._in_title = False
        self._title_parts: list[str] = []
        self._in_quote = 0
        self._current_type: str | None = None
        self._current_parts: list[str] = []
        self._loose_parts: list[str] = []

    def _flush_current(self) -> None:
        if self._current_type and self._current_parts:
            text = _clean_inline("".join(self._current_parts))
            if text:
                btype = "quote" if (self._in_quote > 0 and self._current_type == "paragraph") else self._current_type
                self.blocks.append({"type": btype, "text": text})
        self._current_parts = []
        self._current_type = None

    def _flush_loose(self) -> None:
        if self._loose_parts:
            text = _clean_inline("".join(self._loose_parts))
            if text:
                btype = "quote" if self._in_quote > 0 else "paragraph"
                self.blocks.append({"type": btype, "text": text})
            self._loose_parts = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag == "title":
            self._in_title = True
            return
        if tag in self.SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return

        if tag in self.QUOTE_TAGS:
            self._flush_loose()
            self._flush_current()
            self._in_quote += 1
        elif tag in self.HEADING_TAGS:
            self._flush_loose()
            self._flush_current()
            self._current_type = "heading"
        elif tag in self.PARA_TAGS:
            self._flush_loose()
            self._flush_current()
            self._current_type = "paragraph"
        elif tag in self.CONTAINER_TAGS:
            self._flush_loose()
        elif tag == "br":
            if self._current_type:
                self._current_parts.append(" ")
            else:
                self._loose_parts.append(" ")

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag == "title":
            self._in_title = False
            self.page_title = _clean_inline("".join(self._title_parts))
            self._title_parts = []
            return
        if tag in self.SKIP_TAGS:
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if self._skip_depth > 0:
            return

        if tag in self.HEADING_TAGS or tag in self.PARA_TAGS:
            self._flush_current()
        elif tag in self.QUOTE_TAGS:
            self._flush_current()
            self._flush_loose()
            self._in_quote = max(0, self._in_quote - 1)
        elif tag in self.CONTAINER_TAGS:
            self._flush_loose()

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self._title_parts.append(data)
            return
        if self._skip_depth > 0:
            return
        if self._current_type:
            self._current_parts.append(data)
        else:
            self._loose_parts.append(data)

    def close(self) -> None:
        super().close()
        self._flush_current()
        self._flush_loose()


def _resolve_zip_path(base_dir: str, rel_href: str) -> str:
    clean_href = rel_href.split("#", 1)[0]
    if base_dir:
        joined = posixpath.normpath(posixpath.join(base_dir, clean_href))
    else:
        joined = posixpath.normpath(clean_href)
    return joined.lstrip("/")


def _parse_epub_toc_ncx(zf: zipfile.ZipFile, ncx_path: str) -> dict[str, str]:
    """Map normalized archive paths -> chapter titles from EPUB2 toc.ncx."""
    toc_map: dict[str, str] = {}
    if ncx_path not in zf.namelist():
        return toc_map
    try:
        root = ET.fromstring(zf.read(ncx_path))
    except Exception:
        return toc_map

    ncx_dir = posixpath.dirname(ncx_path)
    for elem in root.iter():
        if _strip_ns(elem.tag).lower() != "navpoint":
            continue
        label = ""
        src = ""
        for child in elem:
            ctag = _strip_ns(child.tag).lower()
            if ctag == "navlabel":
                label = _clean_inline("".join(child.itertext()))
            elif ctag == "content":
                src = child.attrib.get("src", "")
        if label and src:
            resolved = _resolve_zip_path(ncx_dir, src)
            toc_map.setdefault(resolved, label)
    return toc_map


def parse_epub(data: bytes, filename: str) -> dict[str, Any]:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        names = set(zf.namelist())

        # 1. Locate OPF file via META-INF/container.xml
        opf_path = ""
        if "META-INF/container.xml" in names:
            c_root = ET.fromstring(zf.read("META-INF/container.xml"))
            for elem in c_root.iter():
                if _strip_ns(elem.tag).lower() == "rootfile":
                    opf_path = elem.attrib.get("full-path", "")
                    if opf_path:
                        break
        if not opf_path or opf_path not in names:
            opf_candidates = [n for n in zf.namelist() if n.lower().endswith(".opf")]
            if not opf_candidates:
                raise ValueError("Invalid EPUB: missing OPF package document.")
            opf_path = opf_candidates[0]

        opf_dir = posixpath.dirname(opf_path)
        opf_root = ET.fromstring(zf.read(opf_path))

        title = ""
        authors: list[str] = []
        cover_meta_id = ""
        manifest: dict[str, tuple[str, str, str]] = {}  # id -> (href, media_type, properties)
        spine_ids: list[str] = []
        ncx_id = ""

        for elem in opf_root:
            tag = _strip_ns(elem.tag).lower()
            if tag == "metadata":
                for m in elem:
                    mtag = _strip_ns(m.tag).lower()
                    if mtag == "title" and not title:
                        title = _clean_inline("".join(m.itertext()))
                    elif mtag == "creator":
                        val = _clean_inline("".join(m.itertext()))
                        if val:
                            authors.append(val)
                    elif mtag == "meta" and m.attrib.get("name", "").lower() == "cover":
                        cover_meta_id = m.attrib.get("content", "")
            elif tag == "manifest":
                for item in elem:
                    if _strip_ns(item.tag).lower() == "item":
                        iid = item.attrib.get("id", "")
                        href = item.attrib.get("href", "")
                        mtype = item.attrib.get("media-type", "")
                        props = item.attrib.get("properties", "")
                        if iid and href:
                            manifest[iid] = (href, mtype, props)
            elif tag == "spine":
                ncx_id = elem.attrib.get("toc", "")
                for itemref in elem:
                    if _strip_ns(itemref.tag).lower() == "itemref":
                        idref = itemref.attrib.get("idref", "")
                        if idref:
                            spine_ids.append(idref)

        # 2. Extract cover image if available
        cover_image: str | None = None
        cover_candidate: tuple[str, str] | None = None

        # Priority A: EPUB3 properties="cover-image"
        for href, mtype, props in manifest.values():
            if "cover-image" in props.split():
                cover_candidate = (href, mtype)
                break
        # Priority B: EPUB2 <meta name="cover" content="id"/>
        if not cover_candidate and cover_meta_id and cover_meta_id in manifest:
            href, mtype, _ = manifest[cover_meta_id]
            cover_candidate = (href, mtype)
        # Priority C: manifest image containing "cover"
        if not cover_candidate:
            for iid, (href, mtype, _) in manifest.items():
                if mtype.startswith("image/") and ("cover" in iid.lower() or "cover" in href.lower()):
                    cover_candidate = (href, mtype)
                    break

        if cover_candidate:
            c_href, c_mime = cover_candidate
            c_path = _resolve_zip_path(opf_dir, c_href)
            if c_path in names:
                cover_image = _make_data_url(zf.read(c_path), c_mime)

        # 3. TOC titles from NCX if present
        toc_map: dict[str, str] = {}
        if ncx_id and ncx_id in manifest:
            ncx_path = _resolve_zip_path(opf_dir, manifest[ncx_id][0])
            toc_map = _parse_epub_toc_ncx(zf, ncx_path)

        # 4. Walk spine chapters
        chapters: list[dict[str, Any]] = []
        for idref in spine_ids:
            if idref not in manifest:
                continue
            href, mtype, props = manifest[idref]
            if "nav" in props.split():
                # Skip pure navigation TOC document if there are other spine items
                if len(spine_ids) > 1:
                    continue
            if mtype and not any(x in mtype for x in ("html", "xml")):
                continue

            item_path = _resolve_zip_path(opf_dir, href)
            if item_path not in names:
                continue

            raw_html = _decode_text_bytes(zf.read(item_path))
            extractor = _HtmlBlockExtractor()
            extractor.feed(raw_html)
            extractor.close()

            if not extractor.blocks:
                continue

            # Determine chapter title
            ch_title = toc_map.get(item_path, "")
            if not ch_title:
                for blk in extractor.blocks[:3]:
                    if blk["type"] == "heading":
                        ch_title = blk["text"]
                        break
            if not ch_title:
                ch_title = extractor.page_title or f"Chapter {len(chapters) + 1}"

            # If first block duplicates chapter title as heading, avoid repeating it blindly
            paras = extractor.blocks
            if len(paras) > 1 and paras[0]["type"] == "heading" and paras[0]["text"] == ch_title:
                paras = paras[1:]

            chapters.append({"title": ch_title, "paragraphs": paras})

    return _build_book(
        title=title or _title_from_filename(filename),
        author=", ".join(authors) if authors else "Unknown Author",
        fmt="epub",
        chapters=chapters,
        cover_image=cover_image,
    )


# ---------------------------------------------------------------------------
# DOCX Parser
# ---------------------------------------------------------------------------


def _extract_docx_paragraph_text(p_elem: ET.Element) -> str:
    parts: list[str] = []
    for elem in p_elem.iter():
        tag = _strip_ns(elem.tag)
        if tag == "t" and elem.text:
            parts.append(elem.text)
        elif tag == "tab":
            parts.append(" ")
        elif tag in ("br", "cr"):
            parts.append("\n")
    return _clean_inline("".join(parts))


def _get_docx_style(p_elem: ET.Element) -> str:
    for child in p_elem:
        if _strip_ns(child.tag) == "pPr":
            for prop in child:
                if _strip_ns(prop.tag) == "pStyle":
                    for k, v in prop.attrib.items():
                        if _strip_ns(k) == "val":
                            return v
    return ""


def parse_docx(data: bytes, filename: str) -> dict[str, Any]:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        names = set(zf.namelist())
        if "word/document.xml" not in names:
            raise ValueError("Invalid DOCX: missing word/document.xml.")

        title = ""
        author = ""
        if "docProps/core.xml" in names:
            try:
                core = ET.fromstring(zf.read("docProps/core.xml"))
                for elem in core.iter():
                    tag = _strip_ns(elem.tag).lower()
                    if tag == "title" and elem.text:
                        title = _clean_inline(elem.text)
                    elif tag == "creator" and elem.text:
                        author = _clean_inline(elem.text)
            except Exception:
                pass

        doc_root = ET.fromstring(zf.read("word/document.xml"))
        body = None
        for child in doc_root:
            if _strip_ns(child.tag) == "body":
                body = child
                break
        if body is None:
            raise ValueError("Invalid DOCX: missing document body.")

        # Collect styled paragraphs
        items: list[tuple[str, str]] = []  # (style, text)
        for child in body:
            if _strip_ns(child.tag) != "p":
                continue
            text = _extract_docx_paragraph_text(child)
            if not text:
                continue
            style = _get_docx_style(child)
            items.append((style, text))

    # Determine heading hierarchy for chapter splits
    h1_styles = {"heading1", "heading 1", "title", "заголовок1", "заголовок 1"}
    h2_styles = {"heading2", "heading 2", "subtitle", "заголовок2", "заголовок 2"}

    has_h1 = any(st.lower() in h1_styles for st, _ in items)
    split_styles = h1_styles if has_h1 else h2_styles

    chapters: list[dict[str, Any]] = []
    current_title = title or _title_from_filename(filename)
    current_paras: list[dict[str, str]] = []

    for idx, (style, text) in enumerate(items):
        st_low = style.lower()
        # Use a leading Title style as document title if core.xml had none
        if idx == 0 and st_low == "title" and not title:
            title = text
            current_title = text
            continue

        if st_low in split_styles or (not has_h1 and _is_heading_line(text)):
            if current_paras:
                chapters.append({"title": current_title, "paragraphs": current_paras})
                current_paras = []
            current_title = text
        elif st_low.startswith(("heading", "заголовок")):
            current_paras.append({"type": "heading", "text": text})
        elif "quote" in st_low or "цитат" in st_low:
            current_paras.append({"type": "quote", "text": text})
        else:
            current_paras.append({"type": "paragraph", "text": text})

    if current_paras:
        chapters.append({"title": current_title, "paragraphs": current_paras})

    return _build_book(
        title=title or _title_from_filename(filename),
        author=author or "Unknown Author",
        fmt="docx",
        chapters=chapters,
    )


# ---------------------------------------------------------------------------
# TXT & Markdown Parser
# ---------------------------------------------------------------------------


def _strip_markdown_inline(text: str) -> str:
    # Links [label](url) -> label, images ![alt](url) -> alt
    text = re.sub(r"!?\[([^\]]+)\]\([^)]+\)", r"\1", text)
    # Bold / italic / code markers
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    text = re.sub(r"__(.+?)__", r"\1", text)
    text = re.sub(r"(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    return _clean_inline(text)


def parse_markdown(data: bytes, filename: str) -> dict[str, Any]:
    raw = _decode_text_bytes(data).replace("\r\n", "\n").replace("\r", "\n")
    lines = raw.split("\n")

    book_title = ""
    chapters: list[dict[str, Any]] = []
    current_title = ""
    current_paras: list[dict[str, str]] = []
    para_buf: list[str] = []
    in_code_fence = False

    def flush_para() -> None:
        nonlocal para_buf
        if not para_buf:
            return
        joined = " ".join(para_buf)
        joined = re.sub(r"([A-Za-zА-Яа-яЁё]{2,})-\s+([a-zа-яё]{2,})", r"\1\2", joined)
        cleaned = _strip_markdown_inline(joined)
        if cleaned:
            current_paras.append({"type": "paragraph", "text": cleaned})
        para_buf = []

    for line in lines:
        stripped = line.strip()
        if stripped.startswith("```"):
            flush_para()
            in_code_fence = not in_code_fence
            continue
        if in_code_fence:
            if stripped:
                current_paras.append({"type": "quote", "text": stripped})
            continue
        if not stripped:
            flush_para()
            continue
        if re.match(r"^[-*_]{3,}$", stripped):
            flush_para()
            continue

        m = re.match(r"^(#{1,6})\s+(.+)$", stripped)
        if m:
            flush_para()
            level = len(m.group(1))
            heading_text = _strip_markdown_inline(m.group(2).rstrip("#").strip())
            if level == 1 and not book_title and not chapters and not current_paras:
                book_title = heading_text
                current_title = heading_text
            elif level <= 2:
                if current_paras:
                    chapters.append(
                        {
                            "title": current_title or f"Chapter {len(chapters) + 1}",
                            "paragraphs": current_paras,
                        }
                    )
                    current_paras = []
                current_title = heading_text
            else:
                current_paras.append({"type": "heading", "text": heading_text})
            continue

        if stripped.startswith(">"):
            flush_para()
            qtxt = _strip_markdown_inline(stripped.lstrip(">").strip())
            if qtxt:
                if current_paras and current_paras[-1]["type"] == "quote":
                    current_paras[-1]["text"] += " " + qtxt
                else:
                    current_paras.append({"type": "quote", "text": qtxt})
            continue

        # Bullet list item -> clean paragraph
        stripped = re.sub(r"^[-*+]\s+", "• ", stripped)
        para_buf.append(stripped)

    flush_para()
    if current_paras:
        chapters.append(
            {
                "title": current_title or book_title or _title_from_filename(filename),
                "paragraphs": current_paras,
            }
        )

    return _build_book(
        title=book_title or _title_from_filename(filename),
        author="Unknown Author",
        fmt="md",
        chapters=chapters,
    )


def parse_txt(data: bytes, filename: str) -> dict[str, Any]:
    raw = _decode_text_bytes(data).replace("\r\n", "\n").replace("\r", "\n")
    # Fix line-break hyphenations before paragraph assembly
    raw = re.sub(r"([A-Za-zА-Яа-яЁё]{2,})-\n([a-zа-яё]{2,})", r"\1\2", raw)

    # Split on blank lines into logical blocks
    blocks = re.split(r"\n\s*\n+", raw)
    paragraphs: list[dict[str, str]] = []

    for blk in blocks:
        lines = [ln.strip() for ln in blk.split("\n") if ln.strip()]
        if not lines:
            continue

        # If a block has a heading on the first line followed by body lines, split them
        if len(lines) > 1 and _is_heading_line(lines[0]):
            paragraphs.append({"type": "heading", "text": _clean_inline(lines[0])})
            body = _clean_inline(" ".join(lines[1:]))
            if body:
                paragraphs.append({"type": "paragraph", "text": body})
            continue

        joined = _clean_inline(" ".join(lines))
        if not joined:
            continue
        if _is_heading_line(joined):
            paragraphs.append({"type": "heading", "text": joined})
        else:
            paragraphs.append({"type": "paragraph", "text": joined})

    title = _title_from_filename(filename)
    chapters = _split_paragraphs_by_headings(paragraphs, default_title=title)
    return _build_book(
        title=title,
        author="Unknown Author",
        fmt="txt",
        chapters=chapters,
    )


# ---------------------------------------------------------------------------
# Public Dispatcher
# ---------------------------------------------------------------------------


def parse_book_bytes(data: bytes, filename: str) -> dict[str, Any]:
    """Parse an uploaded book file into the Unified Book JSON schema."""
    if not data:
        raise ValueError("Uploaded file is empty.")

    lower_name = filename.lower()
    if lower_name.endswith(".fb2.zip") or lower_name.endswith(".fb2"):
        return parse_fb2(data, filename)

    ext = Path(lower_name).suffix
    if ext not in SUPPORTED_EXTENSIONS:
        supported = ", ".join(sorted(SUPPORTED_EXTENSIONS))
        raise ValueError(f"Unsupported file format '{ext}'. Supported: {supported}")

    if ext == ".pdf":
        return parse_pdf(data, filename)
    if ext == ".epub":
        return parse_epub(data, filename)
    if ext == ".docx":
        return parse_docx(data, filename)
    if ext == ".md":
        return parse_markdown(data, filename)
    return parse_txt(data, filename)

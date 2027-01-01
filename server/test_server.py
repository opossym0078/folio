"""Automated test suite for Folio Reader Python backend.

Covers:
- Smart Reflow parsers for .pdf, .fb2, .epub, .docx, .txt, and .md using synthetic fixtures
- Dictionary lookup, batch example translation, MyMemory fallback, SQLite cache, AI explain
- Neural Edge TTS rate mapping, disk caching, and graceful 503 fallback
- FastAPI REST endpoints, CORS, validation, and static security via TestClient
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from server import dictionary, main, parsers, tts  # noqa: E402

TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


# ---------------------------------------------------------------------------
# Synthetic Book Fixture Builders
# ---------------------------------------------------------------------------


def build_synthetic_pdf(pages_lines: list[list[str]], title: str = "Synthetic Novel", author: str = "Jane Writer") -> bytes:
    """Construct a valid minimal multi-page PDF 1.4 binary readable by pypdf."""
    objects: list[bytes] = []

    def add_obj(body: bytes) -> int:
        objects.append(body)
        return len(objects)

    def esc(s: str) -> str:
        return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    # Reserve IDs: 1=Catalog, 2=Pages, 3=Font, 4=Info
    add_obj(b"")  # placeholder 1
    add_obj(b"")  # placeholder 2
    font_id = add_obj(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    info_id = add_obj(f"<< /Title ({esc(title)}) /Author ({esc(author)}) >>".encode("latin-1"))

    page_ids: list[int] = []
    for lines in pages_lines:
        cmds = ["BT", "/F1 12 Tf", "72 740 Td", "16 TL"]
        for i, line in enumerate(lines):
            if i == 0:
                cmds.append(f"({esc(line)}) Tj")
            else:
                cmds.append(f"T* ({esc(line)}) Tj")
        cmds.append("ET")
        stream_data = "\n".join(cmds).encode("latin-1")
        content_id = add_obj(
            f"<< /Length {len(stream_data)} >>\nstream\n".encode("latin-1")
            + stream_data
            + b"\nendstream"
        )
        page_id = add_obj(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> "
            f"/Contents {content_id} 0 R >>".encode("latin-1")
        )
        page_ids.append(page_id)

    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects[0] = b"<< /Type /Catalog /Pages 2 0 R >>"
    objects[1] = f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode("latin-1")

    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = [0]
    for idx, obj_body in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(f"{idx} 0 obj\n".encode("latin-1"))
        out.write(obj_body)
        out.write(b"\nendobj\n")

    xref_pos = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n".encode("latin-1"))
    out.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.write(f"{off:010d} 00000 n \n".encode("latin-1"))
    out.write(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R /Info {info_id} 0 R >>\n"
        f"startxref\n{xref_pos}\n%%EOF\n".encode("latin-1")
    )
    return out.getvalue()


def build_synthetic_fb2() -> bytes:
    cover_b64 = base64.b64encode(TINY_PNG).decode("ascii")
    xml = f"""<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
  <description>
    <title-info>
      <author><first-name>Arthur</first-name><last-name>Doyle</last-name></author>
      <book-title>The Amber Study</book-title>
      <coverpage><image l:href="#cover.png"/></coverpage>
    </title-info>
  </description>
  <body>
    <section>
      <title><p>Chapter I. The Clue</p></title>
      <epigraph><p>Observe everything carefully.</p></epigraph>
      <p>The morning fog lingered along Baker Street.</p>
      <subtitle>A Strange Note</subtitle>
      <cite><p>Meet me by the river at dusk.</p></cite>
    </section>
    <section>
      <title><p>Chapter II. The Resolution</p></title>
      <p>Holmes smiled and folded the yellow envelope neatly.</p>
    </section>
  </body>
  <body name="notes">
    <section><p>Footnote text that should not appear in main chapters.</p></section>
  </body>
  <binary id="cover.png" content-type="image/png">{cover_b64}</binary>
</FictionBook>"""
    return xml.encode("utf-8")


def build_synthetic_epub() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip")
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>""",
        )
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Tales of the Sea</dc:title>
    <dc:creator>Herman Melville</dc:creator>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>""",
        )
        zf.writestr(
            "OEBPS/toc.ncx",
            """<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/">
  <navMap>
    <navPoint id="np1"><navLabel><text>Departure</text></navLabel><content src="ch1.xhtml"/></navPoint>
    <navPoint id="np2"><navLabel><text>Open Water</text></navLabel><content src="ch2.xhtml"/></navPoint>
  </navMap>
</ncx>""",
        )
        zf.writestr("OEBPS/images/cover.png", TINY_PNG)
        zf.writestr(
            "OEBPS/ch1.xhtml",
            """<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Departure</title></head>
<body><h1>Departure</h1><p>Call me Ishmael. The wind was sharp and salt-sweet.</p>
<blockquote><p>The sea remembers every sailor.</p></blockquote></body></html>""",
        )
        zf.writestr(
            "OEBPS/ch2.xhtml",
            """<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Open Water</title></head>
<body><h1>Open Water</h1><p>White sails rose against the amber sunrise.</p></body></html>""",
        )
    return buf.getvalue()


def build_synthetic_docx() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "docProps/core.xml",
            """<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
                   xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>Letters from Autumn</dc:title>
  <dc:creator>Clara Vance</dc:creator>
</cp:coreProperties>""",
        )
        zf.writestr(
            "word/document.xml",
            """<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Part One: October</w:t></w:r></w:p>
    <w:p><w:r><w:t>Golden leaves drifted across the quiet courtyard.</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>Every season writes its own letter.</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Part Two: November</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Evening Rain</w:t></w:r></w:p>
    <w:p><w:r><w:t>Lanterns glowed warmly behind the frosted glass.</w:t></w:r></w:p>
  </w:body>
</w:document>""",
        )
    return buf.getvalue()


def assert_unified_book_schema(tc: unittest.TestCase, book: dict, expected_format: str) -> None:
    required_top = {
        "id", "title", "author", "format", "coverColor", "coverImage",
        "createdAt", "lastReadAt", "wordCount", "isDemo", "chapters",
        "progress", "bookmarks",
    }
    tc.assertTrue(required_top.issubset(book.keys()), f"Missing keys: {required_top - set(book.keys())}")
    tc.assertTrue(book["id"].startswith("book_"))
    tc.assertEqual(book["format"], expected_format)
    tc.assertFalse(book["isDemo"])
    tc.assertGreater(book["wordCount"], 0)
    tc.assertIsInstance(book["createdAt"], int)
    tc.assertEqual(book["bookmarks"], [])
    tc.assertEqual(
        book["progress"],
        {"chapterIndex": 0, "paragraphIndex": 0, "pageIndex": 0, "scrollRatio": 0, "percent": 0},
    )
    tc.assertGreaterEqual(len(book["chapters"]), 1)
    for ch in book["chapters"]:
        tc.assertIn("id", ch)
        tc.assertIn("title", ch)
        tc.assertGreaterEqual(len(ch["paragraphs"]), 1)
        for p in ch["paragraphs"]:
            tc.assertIn("id", p)
            tc.assertIn(p["type"], ("heading", "paragraph", "quote"))
            tc.assertTrue(p["text"].strip())


# ---------------------------------------------------------------------------
# Parser Tests
# ---------------------------------------------------------------------------


class TestParsers(unittest.TestCase):
    def test_parse_pdf_smart_reflow(self) -> None:
        pages = [
            [
                "THE AMBER CHRONICLE",
                "CHAPTER 1",
                "It was a bright and won-",
                "derful morning when Alice walked into the quiet library.",
                "She noticed an old leather volume resting on the oak table.",
                "1",
            ],
            [
                "THE AMBER CHRONICLE",
                "Inside the cover was a handwritten map of forgotten harbors",
                "and sunlit islands far beyond the northern horizon.",
                "2",
            ],
            [
                "THE AMBER CHRONICLE",
                "CHAPTER 2",
                "By sunset the rain had cleared, leaving silver puddles across",
                "the cobbled square near the station.",
                "3",
            ],
            [
                "THE AMBER CHRONICLE",
                "Alice packed her notebook and stepped aboard the evening train.",
                "4",
            ],
        ]
        pdf_bytes = build_synthetic_pdf(pages, title="The Amber Chronicle", author="E. Bennett")
        book = parsers.parse_book_bytes(pdf_bytes, "amber.pdf")
        assert_unified_book_schema(self, book, "pdf")
        self.assertEqual(book["title"], "The Amber Chronicle")
        self.assertEqual(book["author"], "E. Bennett")
        self.assertEqual(len(book["chapters"]), 2)
        full_text = " ".join(
            p["text"] for ch in book["chapters"] for p in ch["paragraphs"]
        )
        # Hyphenation repaired
        self.assertIn("wonderful", full_text)
        self.assertNotIn("won- derful", full_text)
        # Repeating running header stripped
        self.assertNotIn("THE AMBER CHRONICLE", full_text)

    def test_parse_fb2(self) -> None:
        book = parsers.parse_book_bytes(build_synthetic_fb2(), "study.fb2")
        assert_unified_book_schema(self, book, "fb2")
        self.assertEqual(book["title"], "The Amber Study")
        self.assertEqual(book["author"], "Arthur Doyle")
        self.assertIsNotNone(book["coverImage"])
        self.assertTrue(book["coverImage"].startswith("data:image/png;base64,"))
        self.assertEqual(len(book["chapters"]), 2)
        types_ch1 = [p["type"] for p in book["chapters"][0]["paragraphs"]]
        self.assertIn("quote", types_ch1)
        self.assertIn("heading", types_ch1)
        self.assertIn("paragraph", types_ch1)
        all_text = " ".join(p["text"] for ch in book["chapters"] for p in ch["paragraphs"])
        self.assertNotIn("Footnote text", all_text)

    def test_parse_epub(self) -> None:
        book = parsers.parse_book_bytes(build_synthetic_epub(), "sea.epub")
        assert_unified_book_schema(self, book, "epub")
        self.assertEqual(book["title"], "Tales of the Sea")
        self.assertEqual(book["author"], "Herman Melville")
        self.assertTrue(book["coverImage"].startswith("data:image/png;base64,"))
        self.assertEqual(len(book["chapters"]), 2)
        self.assertEqual(book["chapters"][0]["title"], "Departure")
        self.assertEqual(book["chapters"][1]["title"], "Open Water")
        self.assertEqual(book["chapters"][0]["paragraphs"][1]["type"], "quote")

    def test_parse_docx(self) -> None:
        book = parsers.parse_book_bytes(build_synthetic_docx(), "autumn.docx")
        assert_unified_book_schema(self, book, "docx")
        self.assertEqual(book["title"], "Letters from Autumn")
        self.assertEqual(book["author"], "Clara Vance")
        self.assertEqual(len(book["chapters"]), 2)
        self.assertEqual(book["chapters"][0]["title"], "Part One: October")
        self.assertEqual(book["chapters"][0]["paragraphs"][1]["type"], "quote")
        self.assertEqual(book["chapters"][1]["paragraphs"][0]["type"], "heading")

    def test_parse_txt_and_chunking(self) -> None:
        txt = (
            "CHAPTER 1\n\n"
            "He walked across the won-\nderful bridge at dawn.\n\n"
            "CHAPTER 2\n\n"
            "The bells chimed softly across the valley.\n"
        ).encode("utf-8")
        book = parsers.parse_book_bytes(txt, "my_story.txt")
        assert_unified_book_schema(self, book, "txt")
        self.assertEqual(len(book["chapters"]), 2)
        self.assertIn("wonderful", book["chapters"][0]["paragraphs"][0]["text"])

        # Long flat TXT (> 3500 words) splits cleanly into ~2500-word sections
        long_para = " ".join(["story"] * 120) + "."
        long_txt = "\n\n".join([long_para] * 35).encode("utf-8")  # 4200 words
        long_book = parsers.parse_book_bytes(long_txt, "huge.txt")
        self.assertGreaterEqual(len(long_book["chapters"]), 2)

    def test_parse_markdown(self) -> None:
        md = (
            "# Quiet Harbor\n\n"
            "## Chapter One\n\n"
            "She read **every** [letter](https://example.com) twice.\n\n"
            "> Courage grows in quiet places.\n\n"
            "## Chapter Two\n\n"
            "### Dawn\n\n"
            "The harbor opened to the blue sky.\n"
        ).encode("utf-8")
        book = parsers.parse_book_bytes(md, "harbor.md")
        assert_unified_book_schema(self, book, "md")
        self.assertEqual(book["title"], "Quiet Harbor")
        self.assertEqual(len(book["chapters"]), 2)
        self.assertIn("every letter twice", book["chapters"][0]["paragraphs"][0]["text"])
        self.assertEqual(book["chapters"][0]["paragraphs"][1]["type"], "quote")


# ---------------------------------------------------------------------------
# Dictionary, Translation, AI Explain, and TTS Unit Tests
# ---------------------------------------------------------------------------


def _mock_dict_transport(request: httpx.Request) -> httpx.Response:
    url = str(request.url)
    if "api.dictionaryapi.dev" in url:
        if url.endswith("/go"):
            return httpx.Response(
                200,
                json=[
                    {
                        "word": "go",
                        "phonetic": "/ɡoʊ/",
                        "phonetics": [
                            {"text": "/ɡoʊ/", "audio": "https://cdn.example/go-us.mp3"},
                            {"text": "/ɡəʊ/", "audio": "https://cdn.example/go-uk.mp3"},
                        ],
                        "meanings": [
                            {
                                "partOfSpeech": "verb",
                                "synonyms": ["move", "travel"],
                                "antonyms": ["stay"],
                                "definitions": [
                                    {
                                        "definition": "Move from one place to another.",
                                        "example": "She went home early.",
                                    }
                                ],
                            }
                        ],
                    }
                ],
            )
        return httpx.Response(404, json={"title": "No Definitions Found"})

    if "translate.googleapis.com" in url:
        q = request.url.params.get("q", "")
        if q == "went":
            return httpx.Response(200, json=[[["пошёл", "went"]], [["verb", ["идти", "ехать"]]]])
        if q == "go":
            return httpx.Response(200, json=[[["идти", "go"]], [["verb", ["идти", "уходить"]]]])
        if "She went home early." in q:
            return httpx.Response(200, json=[[["Она пошла домой рано.", q]]])
        if "Move from one place to another." in q:
            return httpx.Response(200, json=[[["Перемещаться из одного места в другое.", q]]])
        return httpx.Response(200, json=[[[f"RU:{q}", q]]])

    if "generativelanguage.googleapis.com" in url:
        ai_json = json.dumps(
            {
                "contextualMeaning": "ушла домой",
                "grammarInSentence": "Past Simple (V2) от неправильного глагола go",
                "nuance": "нейтральный разговорный стиль",
                "examples": [{"en": "They went to the library.", "ru": "Они пошли в библиотеку."}],
            },
            ensure_ascii=False,
        )
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": ai_json}]}}]},
        )

    if "api.openai.com" in url:
        ai_json = json.dumps(
            {
                "contextualMeaning": "пошла",
                "grammarInSentence": "глагол в Past Simple",
                "nuance": "простое действие в прошлом",
                "examples": [{"en": "He went away.", "ru": "Он ушёл."}],
            },
            ensure_ascii=False,
        )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": f"```json\n{ai_json}\n```"}}]},
        )

    return httpx.Response(404)


class TestDictionaryAndTTS(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.test_cache = dictionary.SQLiteCache(Path(self._tmpdir.name) / "test_cache.db")

    def tearDown(self) -> None:
        self.test_cache.close()
        self._tmpdir.cleanup()

    def test_lemmatizer_candidates(self) -> None:
        self.assertEqual(dictionary.normalize_word(" “Went!” "), "went")
        self.assertEqual(dictionary.candidate_lemmas("went")[0], "go")
        self.assertEqual(dictionary.candidate_lemmas("children")[0], "child")
        self.assertIn("run", dictionary.candidate_lemmas("running"))
        self.assertEqual(dictionary.candidate_lemmas("morning"), ["morning"])

    def test_lookup_word_and_cache(self) -> None:
        async def run() -> tuple[dict, dict]:
            transport = httpx.MockTransport(_mock_dict_transport)
            async with httpx.AsyncClient(transport=transport) as client:
                with patch.object(dictionary, "get_cache", return_value=self.test_cache):
                    first = await dictionary.lookup_word("went", context="She went home.", client=client)
                    second = await dictionary.lookup_word("Went", client=client)
            return first, second

        first, second = asyncio.run(run())
        self.assertEqual(first["lemma"], "go")
        self.assertEqual(first["phonetic"], "/ɡoʊ/")
        self.assertEqual(first["phonetics"], {"us": "/ɡoʊ/", "uk": "/ɡəʊ/"})
        self.assertEqual(first["audioUrl"], "https://cdn.example/go-us.mp3")
        self.assertEqual(first["quickTranslation"], "пошёл")
        self.assertEqual(first["partOfSpeechPrimary"], "verb")
        self.assertEqual(first["source"], "server")
        self.assertEqual(first["meanings"][0]["partOfSpeechRu"], "глагол")
        self.assertEqual(first["meanings"][0]["definitions"][0]["exampleRu"], "Она пошла домой рано.")
        self.assertEqual(first["examples"], [{"en": "She went home early.", "ru": "Она пошла домой рано."}])
        # Second call preserves original query casing while serving from cache
        self.assertEqual(second["query"], "Went")
        self.assertEqual(second["lemma"], "go")

    def test_lookup_word_datamuse_fallback_short_gloss_and_proper_name(self) -> None:
        def dm_handler(request: httpx.Request) -> httpx.Response:
            url = str(request.url)
            if "api.dictionaryapi.dev" in url:
                return httpx.Response(404, json={"title": "No Definitions Found"})
            if "api.datamuse.com" in url:
                sp = request.url.params.get("sp", "")
                if sp == "heiresses":
                    return httpx.Response(
                        200,
                        json=[
                            {
                                "word": "heiresses",
                                "tags": ["ipa_pron:ˈɛrʌsɪz"],
                                "defs": ["n\tA woman who inherits property or rank."],
                            }
                        ],
                    )
                if sp == "hermia":
                    return httpx.Response(
                        200,
                        json=[
                            {
                                "word": "hermia",
                                "tags": ["ipa_pron:hˈɝmiʌ"],
                                "defs": ["n\tA female given name."],
                            }
                        ],
                    )
                return httpx.Response(200, json=[])
            if "translate.googleapis.com" in url:
                q = request.url.params.get("q", "")
                mapping = {
                    "heiresses": "наследницы",
                    "heiress": "наследница",
                    "hermia": "Гермия",
                    "A woman who inherits property or rank.": "Женщина, наследующая имущество или титул.",
                    "A female given name.": "Женское имя.",
                }
                return httpx.Response(200, json=[[[mapping.get(q, f"RU:{q}"), q]]])
            return httpx.Response(404)

        async def run() -> tuple[dict, dict]:
            transport = httpx.MockTransport(dm_handler)
            async with httpx.AsyncClient(transport=transport) as client:
                with patch.object(dictionary, "get_cache", return_value=self.test_cache):
                    r_heiresses = await dictionary.lookup_word("heiresses", client=client)
                    r_hermia = await dictionary.lookup_word("Hermia", client=client)
            return r_heiresses, r_hermia

        r_heiresses, r_hermia = asyncio.run(run())
        self.assertEqual(r_heiresses["phonetic"], "/ˈɛrʌsɪz/")
        self.assertEqual(r_heiresses["quickTranslation"], "наследницы")
        self.assertEqual(r_heiresses["shortGloss"], "Женщина, наследующая имущество или титул")
        self.assertFalse(r_heiresses["isProperName"])

        self.assertEqual(r_hermia["phonetic"], "/hˈɝmiʌ/")
        self.assertEqual(r_hermia["quickTranslation"], "Гермия")
        self.assertEqual(r_hermia["shortGloss"], "Женское имя")
        self.assertTrue(r_hermia["isProperName"])

    def test_translate_mymemory_fallback(self) -> None:
        def fallback_handler(request: httpx.Request) -> httpx.Response:
            if "translate.googleapis.com" in str(request.url):
                return httpx.Response(503)
            if "mymemory" in str(request.url):
                return httpx.Response(200, json={"responseData": {"translatedText": "Доброе утро"}})
            return httpx.Response(404)

        async def run() -> tuple[dict, dict]:
            transport = httpx.MockTransport(fallback_handler)
            async with httpx.AsyncClient(transport=transport) as client:
                with patch.object(dictionary, "get_cache", return_value=self.test_cache):
                    r1 = await dictionary.translate_text("Good morning", client=client)
                    r2 = await dictionary.translate_text("Good morning", client=client)
            return r1, r2

        r1, r2 = asyncio.run(run())
        self.assertEqual(r1, {"translation": "Доброе утро", "source": "mymemory"})
        self.assertEqual(r2, {"translation": "Доброе утро", "source": "cache"})

    def test_ai_explain_gemini_and_openai(self) -> None:
        async def run() -> tuple[dict, dict]:
            transport = httpx.MockTransport(_mock_dict_transport)
            async with httpx.AsyncClient(transport=transport) as client:
                g = await dictionary.ai_explain("went", "She went home.", "gemini", "fake-key", client=client)
                o = await dictionary.ai_explain("went", "She went home.", "openai", "fake-key", client=client)
            return g, o

        g, o = asyncio.run(run())
        self.assertEqual(g["contextualMeaning"], "ушла домой")
        self.assertEqual(g["modelUsed"], dictionary.GEMINI_FALLBACK_MODELS[0])
        self.assertEqual(len(g["examples"]), 1)
        self.assertEqual(o["contextualMeaning"], "пошла")
        self.assertEqual(o["modelUsed"], "gpt-4o-mini")
        self.assertEqual(o["examples"][0]["en"], "He went away.")

    def test_ai_explain_gemini_fallback_chain_and_auth_stop(self) -> None:
        attempts: list[tuple[str, dict]] = []

        def fallback_transport(request: httpx.Request) -> httpx.Response:
            url = str(request.url)
            body = json.loads(request.content.decode("utf-8"))
            attempts.append((url, body))
            if "gemini-3.5-flash-lite" in url:
                return httpx.Response(429, json={"error": {"message": "Rate limit"}})
            if "gemini-3.1-flash-lite" in url:
                return httpx.Response(503, json={"error": {"message": "Overloaded"}})
            if "gemma-4-31b-it" in url:
                ai_json = json.dumps(
                    {
                        "contextualMeaning": "стояла у окна",
                        "grammarInSentence": "Past Simple (V2) от глагола stand",
                        "nuance": "нейтральное повествование",
                        "examples": [{"en": "He stood still.", "ru": "Он стоял неподвижно."}],
                    },
                    ensure_ascii=False,
                )
                return httpx.Response(
                    200,
                    json={
                        "candidates": [
                            {
                                "content": {
                                    "parts": [
                                        {"thought": True, "text": "Internal reasoning that must be ignored."},
                                        {"text": f"```json\n{ai_json}\n```"},
                                    ]
                                }
                            }
                        ]
                    },
                )
            return httpx.Response(404)

        async def run_fallback() -> dict:
            async with httpx.AsyncClient(transport=httpx.MockTransport(fallback_transport)) as client:
                return await dictionary.ai_explain(
                    "stood",
                    "She stood by the window.",
                    "gemini",
                    "test-dummy-key",
                    client=client,
                )

        res = asyncio.run(run_fallback())
        self.assertEqual(res["modelUsed"], "gemma-4-31b-it")
        self.assertEqual(res["contextualMeaning"], "стояла у окна")
        self.assertEqual(len(attempts), 3)
        # First two (Gemini) include responseMimeType; third (Gemma) omits responseMimeType
        self.assertEqual(attempts[0][1]["generationConfig"].get("responseMimeType"), "application/json")
        self.assertEqual(attempts[1][1]["generationConfig"].get("responseMimeType"), "application/json")
        self.assertNotIn("responseMimeType", attempts[2][1]["generationConfig"])

        # Auth error (401/403) must stop immediately without retrying fallback models
        auth_attempts: list[str] = []

        def auth_fail_transport(request: httpx.Request) -> httpx.Response:
            auth_attempts.append(str(request.url))
            return httpx.Response(403, json={"error": {"message": "Forbidden"}})

        async def run_auth_fail() -> None:
            async with httpx.AsyncClient(transport=httpx.MockTransport(auth_fail_transport)) as client:
                await dictionary.ai_explain("stood", "She stood.", "gemini", "bad-dummy-key", client=client)

        with self.assertRaises(dictionary.AIProviderError) as ctx:
            asyncio.run(run_auth_fail())
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(len(auth_attempts), 1)

        # Verify local .env reader helper without mutating real env
        env_file = Path(self._tmpdir.name) / ".env"
        env_file.write_text("# comment\nGEMINI_API_KEY=\"dummy_local_env_val\"\n", encoding="utf-8")
        self.assertEqual(dictionary._read_env_file_key(env_file, "GEMINI_API_KEY"), "dummy_local_env_val")

    def test_tts_rate_and_cache(self) -> None:
        self.assertEqual(tts.format_rate(0.6), "-40%")
        self.assertEqual(tts.format_rate(1.0), "+0%")
        self.assertEqual(tts.format_rate(1.4), "+40%")
        self.assertEqual(tts.format_rate(0.1), "-40%")
        self.assertEqual(tts.format_rate(3.0), "+40%")

        call_count = 0

        class FakeCommunicate:
            def __init__(self, text: str, voice: str, rate: str) -> None:
                self.voice = voice
                self.rate = rate

            async def stream(self):
                nonlocal call_count
                call_count += 1
                yield {"type": "audio", "data": b"ID3FAKE_MP3_DATA"}

        cache_dir = Path(self._tmpdir.name) / "tts_cache"
        cache_dir.mkdir()

        async def run() -> tuple[bytes, bytes]:
            with patch.object(tts, "get_tts_cache_dir", return_value=cache_dir), patch.object(
                tts.edge_tts, "Communicate", FakeCommunicate
            ):
                b1 = await tts.synthesize_speech("wonderful", accent="uk", rate=0.9)
                b2 = await tts.synthesize_speech("wonderful", accent="uk", rate=0.9)
            return b1, b2

        b1, b2 = asyncio.run(run())
        self.assertEqual(b1, b"ID3FAKE_MP3_DATA")
        self.assertEqual(b2, b"ID3FAKE_MP3_DATA")
        self.assertEqual(call_count, 1)  # Second call hit disk cache


# ---------------------------------------------------------------------------
# FastAPI Endpoint Integration Tests
# ---------------------------------------------------------------------------


class TestFastAPIRoutes(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(main.app)

    def test_health_and_cors(self) -> None:
        resp = self.client.get("/api/health", headers={"Origin": "http://localhost:3000"})
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["ok"])
        self.assertEqual(body["version"], "1.0.0")
        self.assertTrue(body["features"]["parse"])
        self.assertTrue(body["features"]["lookup"])
        self.assertIn("ai", body["features"])
        self.assertIsInstance(body["features"]["ai"], bool)
        self.assertEqual(resp.headers.get("access-control-allow-origin"), "*")

    def test_parse_endpoint_all_formats(self) -> None:
        fixtures = [
            ("sample.pdf", build_synthetic_pdf([["CHAPTER 1", "Hello world."], ["CHAPTER 2", "Second page."]]), "pdf"),
            ("sample.fb2", build_synthetic_fb2(), "fb2"),
            ("sample.epub", build_synthetic_epub(), "epub"),
            ("sample.docx", build_synthetic_docx(), "docx"),
            ("sample.txt", b"CHAPTER 1\n\nSimple text paragraph.\n", "txt"),
            ("sample.md", b"# Demo\n\nA markdown paragraph.\n", "md"),
        ]
        for fname, content, fmt in fixtures:
            resp = self.client.post("/api/parse", files={"file": (fname, content, "application/octet-stream")})
            self.assertEqual(resp.status_code, 200, f"Failed for {fname}: {resp.text}")
            assert_unified_book_schema(self, resp.json(), fmt)

    def test_parse_endpoint_errors(self) -> None:
        resp_empty = self.client.post("/api/parse", files={"file": ("empty.txt", b"", "text/plain")})
        self.assertEqual(resp_empty.status_code, 400)

        resp_bad = self.client.post("/api/parse", files={"file": ("bad.exe", b"MZ...", "application/octet-stream")})
        self.assertEqual(resp_bad.status_code, 400)

    def test_lookup_translate_ai_and_tts_routes(self) -> None:
        fake_lookup = {
            "query": "went",
            "lemma": "go",
            "phonetic": "/ɡoʊ/",
            "phonetics": {"us": "/ɡoʊ/", "uk": "/ɡəʊ/"},
            "audioUrl": None,
            "quickTranslation": "пошёл",
            "partOfSpeechPrimary": "verb",
            "meanings": [],
            "examples": [],
            "source": "server",
        }
        with patch.object(dictionary, "lookup_word", return_value=fake_lookup):
            r = self.client.get("/api/lookup", params={"word": "went", "context": "He went out."})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["lemma"], "go")

        with patch.object(dictionary, "translate_text", return_value={"translation": "Привет", "source": "google"}):
            r = self.client.post("/api/translate", json={"text": "Hello", "from": "en", "to": "ru"})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json(), {"translation": "Привет", "source": "google"})

        fake_ai = {
            "contextualMeaning": "ушёл",
            "grammarInSentence": "Past Simple",
            "nuance": "нейтральное",
            "examples": [],
        }
        with patch.object(dictionary, "ai_explain", return_value=fake_ai):
            r = self.client.post(
                "/api/ai-explain",
                json={"word": "went", "sentence": "He went.", "provider": "gemini", "apiKey": "k"},
            )
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["contextualMeaning"], "ушёл")

        with patch.object(tts, "synthesize_speech", return_value=b"ID3MOCK"):
            r = self.client.get("/api/tts", params={"text": "wonderful", "accent": "us", "rate": 1.0})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.headers["content-type"], "audio/mpeg")
            self.assertEqual(r.content, b"ID3MOCK")

        with patch.object(tts, "synthesize_speech", side_effect=tts.TTSUnavailableError("offline")):
            r = self.client.get("/api/tts", params={"text": "wonderful", "accent": "us"})
            self.assertEqual(r.status_code, 503)

    def test_static_path_traversal_blocked(self) -> None:
        r = self.client.get("/../server/main.py")
        self.assertEqual(r.status_code, 404)

    def test_static_web_serving_and_no_cache_headers(self) -> None:
        if not (main.WEB_DIR / "index.html").is_file():
            self.skipTest("web/index.html not present yet")
        r_index = self.client.get("/")
        self.assertEqual(r_index.status_code, 200)
        self.assertIn("text/html", r_index.headers.get("content-type", ""))
        self.assertIn("no-cache", r_index.headers.get("cache-control", ""))

        if (main.WEB_DIR / "sw.js").is_file():
            r_sw = self.client.get("/sw.js")
            self.assertEqual(r_sw.status_code, 200)
            self.assertIn("javascript", r_sw.headers.get("content-type", ""))
            self.assertIn("no-cache", r_sw.headers.get("cache-control", ""))


if __name__ == "__main__":
    unittest.main(verbosity=2)

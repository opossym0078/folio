"""Dictionary lookup, machine translation, SQLite cache, and optional AI explain.

Provides:
- SQLite persistent cache (server/cache.db with automatic fallback to user cache dir
  if the project folder is read-only / Protected Folder on Windows).
- lookup_word(word, context=""): Free Dictionary API + Google Translate (gtx) +
  MyMemory fallback + batched Russian translations for example sentences & definitions.
- translate_text(text, src="en", dest="ru"): cached phrase/sentence/paragraph translation.
- ai_explain(word, sentence, provider, api_key, model=""): optional Gemini / OpenAI
  contextual explanation returning structured JSON.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import sqlite3
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

import httpx

FREE_DICT_URL = "https://api.dictionaryapi.dev/api/v2/entries/en/{word}"
DATAMUSE_URL = "https://api.datamuse.com/words"
GOOGLE_GTX_URL = "https://translate.googleapis.com/translate_a/single"
MYMEMORY_URL = "https://api.mymemory.translated.net/get"

DATAMUSE_POS_MAP: dict[str, str] = {
    "n": "noun",
    "v": "verb",
    "adj": "adjective",
    "adv": "adverb",
    "u": "noun",
}

PROPER_NAME_DEF_RE = re.compile(
    r"\b(?:given name|female given name|male given name|surname|family name|"
    r"proper noun|city in|town in|country in|river in|character in)\b",
    re.IGNORECASE,
)
GEMINI_URL_TMPL = (
    "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
)
OPENAI_URL = "https://api.openai.com/v1/chat/completions"

GEMINI_FALLBACK_MODELS: list[str] = [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemma-4-31b-it",
]

CACHE_TTL_SECONDS = 30 * 24 * 3600  # 30 days
HTTP_TIMEOUT = 8.0
AI_HTTP_TIMEOUT = 25.0
GEMINI_ATTEMPT_TIMEOUT = 12.0
GEMMA_ATTEMPT_TIMEOUT = 16.0


def _read_env_file_key(env_path: Path, key_name: str) -> str:
    """Parse KEY=VALUE from a local gitignored .env file using stdlib only."""
    try:
        if not env_path.is_file():
            return ""
        for raw_line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[7:].strip()
            if "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() != key_name:
                continue
            val = v.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                val = val[1:-1].strip()
            else:
                val = val.split(" #", 1)[0].strip()
            if val:
                return val
    except OSError:
        return ""
    return ""


def get_server_gemini_key() -> str:
    """Resolve optional local GEMINI_API_KEY from environment or gitignored .env files."""
    env_val = os.environ.get("GEMINI_API_KEY", "").strip()
    if env_val:
        return env_val
    server_dir = Path(__file__).resolve().parent
    for candidate in (server_dir / ".env", server_dir.parent / ".env"):
        found = _read_env_file_key(candidate, "GEMINI_API_KEY")
        if found:
            return found
    return ""

POS_RU_MAP: dict[str, str] = {
    "noun": "существительное",
    "verb": "глагол",
    "adjective": "прилагательное",
    "adverb": "наречие",
    "pronoun": "местоимение",
    "preposition": "предлог",
    "conjunction": "союз",
    "interjection": "междометие",
    "exclamation": "междометие",
    "determiner": "определитель",
    "article": "артикль",
    "numeral": "числительное",
    "abbreviation": "сокращение",
    "auxiliary verb": "вспомогательный глагол",
    "modal verb": "модальный глагол",
    "phrasal verb": "фразовый глагол",
    "idiom": "идиома",
}

# Common irregular verb forms, irregular plurals, and irregular comparatives -> base lemma
IRREGULAR_TO_LEMMA: dict[str, str] = {
    # be / have / do / modals
    "am": "be", "is": "be", "are": "be", "was": "be", "were": "be", "been": "be", "being": "be",
    "has": "have", "had": "have", "having": "have",
    "does": "do", "did": "do", "done": "do",
    # high-frequency irregular verbs
    "went": "go", "gone": "go", "goes": "go",
    "said": "say", "made": "make", "came": "come",
    "took": "take", "taken": "take",
    "saw": "see", "seen": "see",
    "knew": "know", "known": "know",
    "got": "get", "gotten": "get",
    "gave": "give", "given": "give",
    "found": "find", "thought": "think", "told": "tell",
    "became": "become", "shown": "show", "left": "leave",
    "felt": "feel", "brought": "bring", "began": "begin", "begun": "begin",
    "kept": "keep", "held": "hold", "wrote": "write", "written": "write",
    "stood": "stand", "heard": "hear", "meant": "mean", "met": "meet",
    "ran": "run", "paid": "pay", "sat": "sit", "spoke": "speak", "spoken": "speak",
    "lay": "lie", "lain": "lie", "led": "lead", "grew": "grow", "grown": "grow",
    "lost": "lose", "fell": "fall", "fallen": "fall", "sent": "send", "built": "build",
    "understood": "understand", "drew": "draw", "drawn": "draw",
    "broke": "break", "broken": "break", "spent": "spend",
    "rose": "rise", "risen": "rise", "drove": "drive", "driven": "drive",
    "bought": "buy", "wore": "wear", "worn": "wear", "chose": "choose", "chosen": "choose",
    "flew": "fly", "flown": "fly", "forgot": "forget", "forgotten": "forget",
    "slept": "sleep", "sang": "sing", "sung": "sing", "swam": "swim", "swum": "swim",
    "drank": "drink", "drunk": "drink", "ate": "eat", "eaten": "eat",
    "stole": "steal", "stolen": "steal", "threw": "throw", "thrown": "throw",
    "caught": "catch", "taught": "teach", "fought": "fight", "sought": "seek",
    "shook": "shake", "shaken": "shake", "shone": "shine",
    "hid": "hide", "hidden": "hide", "bit": "bite", "bitten": "bite",
    "blew": "blow", "blown": "blow", "froze": "freeze", "frozen": "freeze",
    "forgave": "forgive", "forgiven": "forgive", "rode": "ride", "ridden": "ride",
    "rang": "ring", "rung": "ring", "sank": "sink", "sunk": "sink",
    "tore": "tear", "torn": "tear", "woke": "wake", "woken": "wake",
    "swore": "swear", "sworn": "swear", "struck": "strike", "stuck": "stick",
    "dug": "dig", "hung": "hang", "won": "win", "lit": "light", "slid": "slide",
    "crept": "creep", "wept": "weep", "swept": "sweep", "leapt": "leap",
    "dealt": "deal", "dreamt": "dream", "knelt": "kneel", "lent": "lend",
    "bent": "bend", "burnt": "burn", "learnt": "learn", "smelt": "smell",
    "spelt": "spell", "spilt": "spill", "spoilt": "spoil",
    "fed": "feed", "bled": "bleed", "bred": "breed", "fled": "flee", "sped": "speed",
    "bound": "bind", "wound": "wind", "ground": "grind", "spun": "spin",
    "stung": "sting", "swung": "swing", "clung": "cling", "flung": "fling",
    "slung": "sling", "wrung": "wring", "shrank": "shrink", "shrunk": "shrink",
    "sprang": "spring", "sprung": "spring", "stank": "stink", "stunk": "stink",
    "forbade": "forbid", "forbidden": "forbid", "beaten": "beat",
    "mistook": "mistake", "mistaken": "mistake", "overcame": "overcome",
    "underwent": "undergo", "undergone": "undergo",
    "withdrew": "withdraw", "withdrawn": "withdraw",
    "sold": "sell", "shot": "shoot", "laid": "lay", "lit": "light",
    "beheld": "behold", "arose": "arise", "arisen": "arise",
    "awoke": "awake", "awoken": "awake", "bore": "bear", "borne": "bear",
    "born": "bear", "bade": "bid", "bidden": "bid",
    # irregular plurals
    "children": "child", "men": "man", "women": "woman", "people": "person",
    "teeth": "tooth", "feet": "foot", "mice": "mouse", "geese": "goose",
    "knives": "knife", "leaves": "leaf", "lives": "life", "wolves": "wolf",
    "wives": "wife", "thieves": "thief", "shelves": "shelf", "halves": "half",
    "calves": "calf", "loaves": "loaf", "oxen": "ox", "phenomena": "phenomenon",
    "criteria": "criterion", "analyses": "analysis", "crises": "crisis",
    "theses": "thesis", "indices": "index", "appendices": "appendix",
    # irregular comparatives / superlatives
    "better": "good", "best": "good", "worse": "bad", "worst": "bad",
    "farther": "far", "farthest": "far", "further": "far", "furthest": "far",
    "less": "little", "least": "little", "more": "much", "most": "much",
    "elder": "old", "eldest": "old",
}

NON_INFLECTED_GUARD = {
    "bed", "red", "fed", "led", "wed", "king", "ring", "thing", "sing", "bring",
    "spring", "string", "wing", "during", "morning", "evening", "something",
    "nothing", "everything", "anything", "business", "glass", "dress", "princess",
    "series", "species", "always", "perhaps", "across", "after", "under", "over",
    "never", "ever", "water", "letter", "mother", "father", "brother", "sister",
    "flower", "power", "tower", "silver", "river", "finger", "winter", "summer",
    "dinner", "corner", "paper", "other", "another", "together", "weather",
    "whether", "rather", "either", "neither", "hundred", "naked", "wicked",
    "sacred", "hatred", "kindred", "this", "his", "its", "us", "thus", "plus",
    "bus", "gas", "yes", "lens", "news", "chaos", "focus", "bonus", "status",
}


class AIProviderError(Exception):
    """Raised when an external AI provider call fails."""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


# ---------------------------------------------------------------------------
# SQLite Persistent Cache
# ---------------------------------------------------------------------------


def _resolve_cache_db_path() -> Path:
    """Use server/cache.db if writable, otherwise fall back to user cache dir."""
    preferred = Path(__file__).resolve().parent / "cache.db"
    try:
        # Probe writability (handles Windows Controlled Folder Access cleanly)
        conn = sqlite3.connect(str(preferred))
        conn.execute("CREATE TABLE IF NOT EXISTS _probe (x INTEGER)")
        conn.execute("DROP TABLE IF EXISTS _probe")
        conn.commit()
        conn.close()
        return preferred
    except Exception:
        base = os.environ.get("LOCALAPPDATA")
        if base:
            fallback_dir = Path(base) / "FolioReader"
        else:
            fallback_dir = Path(tempfile.gettempdir()) / "FolioReader"
        fallback_dir.mkdir(parents=True, exist_ok=True)
        return fallback_dir / "cache.db"


class SQLiteCache:
    """Thread-safe key-value JSON cache backed by SQLite."""

    def __init__(self, db_path: Path | None = None) -> None:
        self._lock = threading.Lock()
        self.db_path = db_path or _resolve_cache_db_path()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.execute(
            """
            CREATE TABLE IF NOT EXISTS kv_cache (
                cache_key TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                created_at REAL NOT NULL
            )
            """
        )
        self._conn.commit()

    def get(self, key: str, ttl: float = CACHE_TTL_SECONDS) -> Any | None:
        now = time.time()
        with self._lock:
            row = self._conn.execute(
                "SELECT payload, created_at FROM kv_cache WHERE cache_key = ?",
                (key,),
            ).fetchone()
            if not row:
                return None
            payload, created_at = row
            if now - created_at > ttl:
                self._conn.execute("DELETE FROM kv_cache WHERE cache_key = ?", (key,))
                self._conn.commit()
                return None
            try:
                return json.loads(payload)
            except json.JSONDecodeError:
                return None

    def set(self, key: str, value: Any) -> None:
        payload = json.dumps(value, ensure_ascii=False)
        now = time.time()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO kv_cache (cache_key, payload, created_at)
                VALUES (?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET
                    payload = excluded.payload,
                    created_at = excluded.created_at
                """,
                (key, payload, now),
            )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()


_cache_instance: SQLiteCache | None = None
_cache_init_lock = threading.Lock()


def get_cache() -> SQLiteCache:
    global _cache_instance
    if _cache_instance is None:
        with _cache_init_lock:
            if _cache_instance is None:
                _cache_instance = SQLiteCache()
    return _cache_instance


# ---------------------------------------------------------------------------
# Word Normalization & Candidate Lemmas
# ---------------------------------------------------------------------------


def normalize_word(raw: str) -> str:
    s = raw.strip().replace("’", "'").replace("‘", "'").replace("`", "'")
    s = re.sub(r"^[^A-Za-z0-9]+|[^A-Za-z0-9]+$", "", s)
    return s.lower()


def candidate_lemmas(clean: str) -> list[str]:
    """Return ordered candidate lemmas to probe on Free Dictionary API."""
    if not clean:
        return []
    candidates: list[str] = []

    def add(w: str) -> None:
        if w and len(w) >= 2 and w not in candidates:
            candidates.append(w)

    if clean in IRREGULAR_TO_LEMMA:
        add(IRREGULAR_TO_LEMMA[clean])
        add(clean)
        return candidates

    add(clean)

    if clean in NON_INFLECTED_GUARD or len(clean) <= 3:
        return candidates

    # Regular suffix heuristics (used only as fallbacks if exact word returns 404 or to find base verb)
    if clean.endswith("ied") and len(clean) > 4:
        add(clean[:-3] + "y")
    elif clean.endswith("ed") and len(clean) > 4:
        stem = clean[:-2]
        if len(stem) >= 3 and stem[-1] == stem[-2] and stem[-1] not in "lsz":
            add(stem[:-1])
        add(stem)
        add(stem + "e")
    elif clean.endswith("ing") and len(clean) > 5:
        stem = clean[:-3]
        if len(stem) >= 3 and stem[-1] == stem[-2]:
            add(stem[:-1])
        add(stem + "e")
        add(stem)
    elif clean.endswith("ies") and len(clean) > 4:
        add(clean[:-3] + "y")
    elif clean.endswith("es") and len(clean) > 4:
        if clean.endswith(("ches", "shes", "sses", "xes", "zes", "oes")):
            add(clean[:-2])
        add(clean[:-1])
    elif clean.endswith("s") and not clean.endswith("ss") and len(clean) > 3:
        add(clean[:-1])

    return candidates


# ---------------------------------------------------------------------------
# Machine Translation (Google Translate GTX -> MyMemory fallback)
# ---------------------------------------------------------------------------


def _split_text_chunks(text: str, max_len: int = 1400) -> list[str]:
    if len(text) <= max_len:
        return [text]
    chunks: list[str] = []
    paragraphs = text.split("\n")
    buf = ""
    for para in paragraphs:
        if len(para) > max_len:
            if buf:
                chunks.append(buf)
                buf = ""
            # Split long paragraph by sentence
            sentences = re.split(r"(?<=[.!?])\s+", para)
            s_buf = ""
            for sent in sentences:
                if s_buf and len(s_buf) + len(sent) + 1 > max_len:
                    chunks.append(s_buf)
                    s_buf = sent
                else:
                    s_buf = f"{s_buf} {sent}".strip() if s_buf else sent
            if s_buf:
                chunks.append(s_buf)
        elif buf and len(buf) + len(para) + 1 > max_len:
            chunks.append(buf)
            buf = para
        else:
            buf = f"{buf}\n{para}" if buf else para
    if buf:
        chunks.append(buf)
    return chunks


async def _google_translate_raw(
    client: httpx.AsyncClient,
    text: str,
    src: str = "en",
    dest: str = "ru",
    include_dict: bool = False,
) -> tuple[str, dict[str, list[str]]] | None:
    """Query Google Translate public gtx endpoint. Returns (translation, pos_dict) or None."""
    params: list[tuple[str, str]] = [
        ("client", "gtx"),
        ("sl", src),
        ("tl", dest),
        ("dt", "t"),
        ("q", text),
    ]
    if include_dict:
        params.extend([("dt", "bd"), ("dt", "rm")])

    try:
        resp = await client.get(GOOGLE_GTX_URL, params=params)
        if resp.status_code != 200:
            return None
        data = resp.json()
        if not isinstance(data, list) or not data:
            return None

        translated_parts: list[str] = []
        if isinstance(data[0], list):
            for seg in data[0]:
                if isinstance(seg, list) and seg and isinstance(seg[0], str):
                    translated_parts.append(seg[0])
        translation = "".join(translated_parts).strip()

        pos_dict: dict[str, list[str]] = {}
        if include_dict and len(data) > 1 and isinstance(data[1], list):
            for entry in data[1]:
                if isinstance(entry, list) and len(entry) >= 2:
                    pos_name = str(entry[0] or "").lower().strip()
                    terms = entry[1]
                    if pos_name and isinstance(terms, list):
                        clean_terms = [str(t).strip() for t in terms if isinstance(t, str) and t.strip()]
                        if clean_terms:
                            pos_dict[pos_name] = clean_terms[:8]

        if not translation and not pos_dict:
            return None
        return translation, pos_dict
    except Exception:
        return None


async def _mymemory_translate_raw(
    client: httpx.AsyncClient,
    text: str,
    src: str = "en",
    dest: str = "ru",
) -> str | None:
    """Query MyMemory public API as fallback."""
    try:
        resp = await client.get(
            MYMEMORY_URL,
            params={"q": text[:480], "langpair": f"{src}|{dest}"},
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        translated = (data.get("responseData") or {}).get("translatedText")
        if isinstance(translated, str) and translated.strip():
            # Reject MyMemory error messages returned in translatedText
            if "MYMEMORY WARNING" in translated.upper():
                return None
            return translated.strip()
        return None
    except Exception:
        return None


async def translate_text(
    text: str,
    src: str = "en",
    dest: str = "ru",
    *,
    client: httpx.AsyncClient | None = None,
) -> dict[str, str]:
    """Translate arbitrary phrase, sentence, or paragraph with SQLite caching."""
    cleaned = text.strip()
    if not cleaned:
        return {"translation": "", "source": "empty"}

    src = (src or "en").strip().lower()
    dest = (dest or "ru").strip().lower()
    cache_hash = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()
    cache_key = f"tr:{src}:{dest}:{cache_hash}"

    cache = get_cache()
    cached = cache.get(cache_key)
    if isinstance(cached, dict) and cached.get("translation"):
        return {"translation": cached["translation"], "source": "cache"}

    owns_client = client is None
    if owns_client:
        client = httpx.AsyncClient(
            timeout=HTTP_TIMEOUT,
            headers={"User-Agent": "FolioReader/1.0"},
        )

    try:
        chunks = _split_text_chunks(cleaned, max_len=1400)
        google_results: list[str] = []
        google_ok = True
        for chunk in chunks:
            res = await _google_translate_raw(client, chunk, src=src, dest=dest)
            if res and res[0]:
                google_results.append(res[0])
            else:
                google_ok = False
                break

        if google_ok and google_results:
            joined = "\n".join(google_results).strip()
            result = {"translation": joined, "source": "google"}
            cache.set(cache_key, result)
            return result

        # Fallback: MyMemory
        mm_chunks = _split_text_chunks(cleaned, max_len=450)
        mm_results: list[str] = []
        for chunk in mm_chunks:
            res_text = await _mymemory_translate_raw(client, chunk, src=src, dest=dest)
            if res_text:
                mm_results.append(res_text)
        if mm_results:
            joined = " ".join(mm_results).strip()
            result = {"translation": joined, "source": "mymemory"}
            cache.set(cache_key, result)
            return result

        return {"translation": "", "source": "unavailable"}
    finally:
        if owns_client:
            await client.aclose()


async def _batch_translate_lines(
    client: httpx.AsyncClient,
    lines: list[str],
    src: str = "en",
    dest: str = "ru",
) -> list[str]:
    """Translate up to ~12 short lines in a single request by joining with newlines."""
    if not lines:
        return []
    sanitized = [re.sub(r"\s+", " ", ln).strip() for ln in lines]
    joined = "\n".join(sanitized)
    res = await _google_translate_raw(client, joined, src=src, dest=dest)
    if res and res[0]:
        parts = [p.strip() for p in res[0].split("\n")]
        if len(parts) == len(sanitized):
            return parts

    # Fallback: translate individually in parallel (limited)
    async def _one(item: str) -> str:
        r = await _google_translate_raw(client, item, src=src, dest=dest)
        if r and r[0]:
            return r[0]
        mm = await _mymemory_translate_raw(client, item, src=src, dest=dest)
        return mm or ""

    return list(await asyncio.gather(*(_one(s) for s in sanitized)))


# ---------------------------------------------------------------------------
# Free Dictionary API + Full Word Lookup
# ---------------------------------------------------------------------------


async def _fetch_free_dictionary(
    client: httpx.AsyncClient,
    candidates: list[str],
) -> tuple[str, list[dict[str, Any]]] | None:
    """Probe Free Dictionary API with ordered lemma candidates."""
    for word in candidates:
        try:
            resp = await client.get(FREE_DICT_URL.format(word=word))
            if resp.status_code == 200:
                payload = resp.json()
                if isinstance(payload, list) and payload:
                    return word, payload
        except Exception:
            continue
    return None


def _extract_phonetics(entries: list[dict[str, Any]]) -> tuple[str, dict[str, str], str | None]:
    main_phonetic = ""
    us_phonetic = ""
    uk_phonetic = ""
    us_audio = ""
    uk_audio = ""
    any_audio = ""

    for entry in entries:
        if not main_phonetic and isinstance(entry.get("phonetic"), str):
            main_phonetic = entry["phonetic"].strip()
        for ph in entry.get("phonetics") or []:
            if not isinstance(ph, dict):
                continue
            txt = str(ph.get("text") or "").strip()
            aud = str(ph.get("audio") or "").strip()
            if aud.startswith("//"):
                aud = "https:" + aud
            if txt and not main_phonetic:
                main_phonetic = txt

            aud_low = aud.lower()
            if "-us." in aud_low or "_us." in aud_low or "-us-" in aud_low:
                if txt and not us_phonetic:
                    us_phonetic = txt
                if aud and not us_audio:
                    us_audio = aud
            elif "-uk." in aud_low or "_uk." in aud_low or "-gb." in aud_low:
                if txt and not uk_phonetic:
                    uk_phonetic = txt
                if aud and not uk_audio:
                    uk_audio = aud
            if aud and not any_audio:
                any_audio = aud

    if not us_phonetic:
        us_phonetic = main_phonetic or uk_phonetic
    if not uk_phonetic:
        uk_phonetic = main_phonetic or us_phonetic
    if not main_phonetic:
        main_phonetic = us_phonetic or uk_phonetic

    audio_url = us_audio or uk_audio or any_audio or None
    return main_phonetic, {"us": us_phonetic, "uk": uk_phonetic}, audio_url


async def _fetch_datamuse(
    client: httpx.AsyncClient,
    words: list[str],
) -> tuple[str, list[tuple[str, str]]]:
    """Fallback lookup via Datamuse API for IPA pronunciation and definitions."""
    seen: list[str] = []
    for w in words:
        wl = (w or "").strip().lower()
        if wl and wl not in seen:
            seen.append(wl)

    found_ipa = ""
    found_defs: list[tuple[str, str]] = []

    for w in seen:
        try:
            resp = await client.get(
                DATAMUSE_URL,
                params={"sp": w, "md": "rd", "ipa": "1", "max": "1"},
            )
            if resp.status_code != 200:
                continue
            payload = resp.json()
            if not isinstance(payload, list) or not payload:
                continue
            item = payload[0]
            if not isinstance(item, dict):
                continue
            if str(item.get("word") or "").lower() != w:
                continue

            if not found_ipa:
                for tag in item.get("tags") or []:
                    if isinstance(tag, str) and tag.startswith("ipa_pron:"):
                        raw_ipa = tag[len("ipa_pron:") :].strip().strip("/")
                        if raw_ipa:
                            raw_ipa = raw_ipa.replace("ɫ", "l")
                            found_ipa = f"/{raw_ipa}/"
                            break

            if not found_defs:
                for raw_def in (item.get("defs") or [])[:4]:
                    if not isinstance(raw_def, str):
                        continue
                    if "\t" in raw_def:
                        pos_code, def_text = raw_def.split("\t", 1)
                        pos_full = DATAMUSE_POS_MAP.get(pos_code.strip().lower(), "noun")
                    else:
                        pos_full = "noun"
                        def_text = raw_def
                    def_text = re.sub(r"^\([^)]+\)\s*", "", def_text.strip()).strip()
                    if def_text:
                        found_defs.append((pos_full, def_text))

            if found_ipa and found_defs:
                break
        except Exception:
            continue

    return found_ipa, found_defs


def _make_short_gloss(raw_ru: str, max_len: int = 95) -> str:
    text = re.sub(r"\s+", " ", (raw_ru or "")).strip()
    if not text:
        return ""
    if len(text) <= max_len:
        return text.rstrip(".")
    # Try cutting cleanly at sentence or clause boundary
    cut = text[:max_len]
    for sep in (". ", "; ", ", "):
        idx = cut.rfind(sep)
        if idx >= 35:
            return cut[:idx].rstrip(".,; ")
    sp = cut.rfind(" ")
    if sp >= 35:
        cut = cut[:sp]
    return cut.rstrip(".,; ") + "…"


async def lookup_word(
    word: str,
    context: str = "",
    *,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Look up an English word via Free Dictionary API + Datamuse + Google Translate + MyMemory."""
    clean = normalize_word(word)
    if not clean:
        raise ValueError("Word must contain at least one alphanumeric character.")

    raw_alpha = re.sub(r"^[^A-Za-z]+|[^A-Za-z]+$", "", word.strip())
    starts_upper = bool(raw_alpha and raw_alpha[0].isupper() and not raw_alpha.isupper())

    cache_key = f"lookup:v2:{clean}:{'cap' if starts_upper else 'low'}"
    cache = get_cache()
    cached = cache.get(cache_key)
    if isinstance(cached, dict):
        result = dict(cached)
        result["query"] = word.strip()
        return result

    candidates = candidate_lemmas(clean)
    primary_lemma = candidates[0] if candidates else clean

    owns_client = client is None
    if owns_client:
        client = httpx.AsyncClient(
            timeout=HTTP_TIMEOUT,
            headers={"User-Agent": "FolioReader/1.0"},
        )

    try:
        # Run Free Dictionary API + Google Translate in parallel
        dict_task = _fetch_free_dictionary(client, candidates)
        tr_clean_task = _google_translate_raw(client, clean, src="en", dest="ru", include_dict=True)
        tr_lemma_task = (
            _google_translate_raw(client, primary_lemma, src="en", dest="ru", include_dict=True)
            if primary_lemma != clean
            else asyncio.sleep(0, result=None)
        )

        dict_res, tr_clean_res, tr_lemma_res = await asyncio.gather(
            dict_task, tr_clean_task, tr_lemma_task
        )

        matched_lemma = primary_lemma
        dict_entries: list[dict[str, Any]] = []
        if dict_res:
            matched_lemma, dict_entries = dict_res

        quick_translation = ""
        pos_translations: dict[str, list[str]] = {}

        if tr_clean_res:
            quick_translation = tr_clean_res[0]
            pos_translations.update(tr_clean_res[1])

        if tr_lemma_res:
            if not quick_translation:
                quick_translation = tr_lemma_res[0]
            for pos_key, terms in tr_lemma_res[1].items():
                existing = pos_translations.setdefault(pos_key, [])
                for t in terms:
                    if t not in existing:
                        existing.append(t)

        # Fallback to MyMemory if Google Translate didn't yield a translation
        if not quick_translation:
            mm_tr = await _mymemory_translate_raw(client, clean, src="en", dest="ru")
            if not mm_tr and matched_lemma != clean:
                mm_tr = await _mymemory_translate_raw(client, matched_lemma, src="en", dest="ru")
            quick_translation = mm_tr or ""

        phonetic, phonetics, audio_url = _extract_phonetics(dict_entries)

        # Datamuse fallback whenever Free Dictionary returned 404 or missed IPA
        dm_defs: list[tuple[str, str]] = []
        if not dict_entries or not phonetic:
            dm_ipa, dm_defs = await _fetch_datamuse(client, [clean, matched_lemma])
            if not phonetic and dm_ipa:
                phonetic = dm_ipa
                phonetics = {"us": dm_ipa, "uk": dm_ipa}

        # Merge meanings by partOfSpeech
        meanings_by_pos: dict[str, dict[str, Any]] = {}
        pos_order: list[str] = []

        for entry in dict_entries:
            for m in entry.get("meanings") or []:
                pos = str(m.get("partOfSpeech") or "").lower().strip()
                if not pos:
                    continue
                if pos not in meanings_by_pos:
                    pos_order.append(pos)
                    meanings_by_pos[pos] = {
                        "partOfSpeech": pos,
                        "partOfSpeechRu": POS_RU_MAP.get(pos, pos),
                        "translations": list(pos_translations.get(pos, [])),
                        "definitions": [],
                        "synonyms": [],
                        "antonyms": [],
                    }
                bucket = meanings_by_pos[pos]

                for syn in m.get("synonyms") or []:
                    s = str(syn).strip()
                    if s and s not in bucket["synonyms"] and len(bucket["synonyms"]) < 10:
                        bucket["synonyms"].append(s)
                for ant in m.get("antonyms") or []:
                    a = str(ant).strip()
                    if a and a not in bucket["antonyms"] and len(bucket["antonyms"]) < 10:
                        bucket["antonyms"].append(a)

                for d in m.get("definitions") or []:
                    if len(bucket["definitions"]) >= 4:
                        break
                    en_def = str(d.get("definition") or "").strip()
                    if not en_def:
                        continue
                    ex_en = str(d.get("example") or "").strip()
                    bucket["definitions"].append(
                        {
                            "en": en_def,
                            "ru": "",
                            "exampleEn": ex_en,
                            "exampleRu": "",
                        }
                    )
                    for syn in d.get("synonyms") or []:
                        s = str(syn).strip()
                        if s and s not in bucket["synonyms"] and len(bucket["synonyms"]) < 10:
                            bucket["synonyms"].append(s)
                    for ant in d.get("antonyms") or []:
                        a = str(ant).strip()
                        if a and a not in bucket["antonyms"] and len(bucket["antonyms"]) < 10:
                            bucket["antonyms"].append(a)

        # Populate meanings from Datamuse definitions when Free Dictionary had none
        if not pos_order and dm_defs:
            for pos, en_def in dm_defs:
                if pos not in meanings_by_pos:
                    pos_order.append(pos)
                    meanings_by_pos[pos] = {
                        "partOfSpeech": pos,
                        "partOfSpeechRu": POS_RU_MAP.get(pos, pos),
                        "translations": list(pos_translations.get(pos, [])),
                        "definitions": [],
                        "synonyms": [],
                        "antonyms": [],
                    }
                if len(meanings_by_pos[pos]["definitions"]) < 4:
                    meanings_by_pos[pos]["definitions"].append(
                        {"en": en_def, "ru": "", "exampleEn": "", "exampleRu": ""}
                    )

        # If both Free Dictionary & Datamuse returned no defs, synthesize from Google Translate `bd`
        if not pos_order and pos_translations:
            for pos, terms in pos_translations.items():
                pos_order.append(pos)
                meanings_by_pos[pos] = {
                    "partOfSpeech": pos,
                    "partOfSpeechRu": POS_RU_MAP.get(pos, pos),
                    "translations": terms[:8],
                    "definitions": [],
                    "synonyms": [],
                    "antonyms": [],
                }

        meanings = [meanings_by_pos[pos] for pos in pos_order]

        # If the queried surface form was an inflected verb (e.g. "went" -> "go"),
        # prioritize the verb meaning first so quick views & examples match the form.
        if clean != matched_lemma and clean in IRREGULAR_TO_LEMMA:
            verb_idx = next(
                (i for i, m in enumerate(meanings) if m["partOfSpeech"] == "verb"),
                None,
            )
            if verb_idx is not None and verb_idx > 0:
                meanings.insert(0, meanings.pop(verb_idx))

        # Collect unique example sentences (up to 8) & definitions (up to 6) round-robin
        # across parts of speech so both verb and noun meanings get Russian translations.
        example_slots: list[tuple[dict[str, Any], str]] = []
        seen_examples: set[str] = set()
        def_slots: list[tuple[dict[str, Any], str]] = []

        max_defs = max((len(m["definitions"]) for m in meanings), default=0)
        for def_idx in range(max_defs):
            for m in meanings:
                if def_idx >= len(m["definitions"]):
                    continue
                d = m["definitions"][def_idx]
                if d["exampleEn"] and d["exampleEn"] not in seen_examples and len(example_slots) < 8:
                    seen_examples.add(d["exampleEn"])
                    example_slots.append((d, d["exampleEn"]))
                if len(def_slots) < 6:
                    def_slots.append((d, d["en"]))

        # Batch-translate example sentences and definitions in parallel (at most 2 tiny HTTP calls!)
        ex_texts = [t for _, t in example_slots]
        def_texts = [t for _, t in def_slots]
        ex_ru_list, def_ru_list = await asyncio.gather(
            _batch_translate_lines(client, ex_texts, src="en", dest="ru"),
            _batch_translate_lines(client, def_texts, src="en", dest="ru"),
        )

        examples_summary: list[dict[str, str]] = []
        for (slot, en_ex), ru_ex in zip(example_slots, ex_ru_list):
            slot["exampleRu"] = ru_ex
            examples_summary.append({"en": en_ex, "ru": ru_ex})

        for (slot, _), ru_def in zip(def_slots, def_ru_list):
            slot["ru"] = ru_def

        # Ensure meanings have translations populated if quickTranslation exists
        if meanings and not meanings[0]["translations"] and quick_translation:
            meanings[0]["translations"] = [quick_translation]

        # Build concise Russian shortGloss and detect proper names
        all_en_defs = [
            d["en"] for m in meanings for d in m["definitions"] if d.get("en")
        ]
        all_ru_defs = [
            d["ru"] for m in meanings for d in m["definitions"] if d.get("ru")
        ]
        short_gloss = _make_short_gloss(all_ru_defs[0]) if all_ru_defs else ""

        def_indicates_proper = any(PROPER_NAME_DEF_RE.search(en_d) for en_d in all_en_defs)
        is_proper_name = bool(
            (def_indicates_proper and (starts_upper or not dict_entries))
            or (starts_upper and not dict_entries and not pos_translations)
        )

        result: dict[str, Any] = {
            "query": word.strip(),
            "lemma": matched_lemma,
            "phonetic": phonetic,
            "phonetics": phonetics,
            "audioUrl": audio_url,
            "quickTranslation": quick_translation,
            "shortGloss": short_gloss,
            "isProperName": is_proper_name,
            "partOfSpeechPrimary": meanings[0]["partOfSpeech"] if meanings else "",
            "meanings": meanings,
            "examples": examples_summary,
            "source": "server",
        }

        if quick_translation or meanings:
            cache.set(cache_key, result)

        return result
    finally:
        if owns_client:
            await client.aclose()


# ---------------------------------------------------------------------------
# Optional AI Contextual Explanation (Gemini / OpenAI)
# ---------------------------------------------------------------------------


def _parse_json_response(raw_text: str) -> dict[str, Any]:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        # Gemma or models without strict JSON MIME may wrap JSON in prose/fences
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start == -1 or end <= start:
            raise
        data = json.loads(cleaned[start : end + 1])
    if not isinstance(data, dict):
        raise ValueError("AI response is not a JSON object.")
    examples_out: list[dict[str, str]] = []
    for ex in data.get("examples") or []:
        if isinstance(ex, dict) and ex.get("en"):
            examples_out.append(
                {
                    "en": str(ex.get("en", "")).strip(),
                    "ru": str(ex.get("ru", "")).strip(),
                }
            )
    return {
        "contextualMeaning": str(data.get("contextualMeaning") or "").strip(),
        "grammarInSentence": str(data.get("grammarInSentence") or "").strip(),
        "nuance": str(data.get("nuance") or "").strip(),
        "examples": examples_out[:4],
    }


async def ai_explain(
    word: str,
    sentence: str,
    provider: str,
    api_key: str = "",
    model: str = "",
    *,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Explain an English word in book context via Gemini (fallback chain) or OpenAI."""
    word = word.strip()
    sentence = sentence.strip()
    provider = (provider or "").strip().lower()
    api_key = (api_key or "").strip()

    if not word:
        raise AIProviderError("Word is required.", status_code=400)
    if provider not in ("gemini", "openai"):
        raise AIProviderError(
            "Unsupported AI provider. Use 'gemini' or 'openai'.", status_code=400
        )
    if provider == "gemini" and not api_key:
        api_key = get_server_gemini_key()
    if not api_key:
        raise AIProviderError("API key is required.", status_code=400)

    prompt = (
        f"You are an expert English-to-Russian literary language tutor.\n"
        f'Explain the English word "{word}" specifically as used in this sentence:\n'
        f'"{sentence or word}"\n\n'
        f"Respond ONLY with a valid JSON object matching this exact schema (all explanations in Russian):\n"
        f'{{\n'
        f'  "contextualMeaning": "точное значение слова именно в этом предложении на русском",\n'
        f'  "grammarInSentence": "грамматическая форма, время/часть речи и роль в предложении",\n'
        f'  "nuance": "стилистический оттенок, устойчивое выражение или важная тонкость употребления",\n'
        f'  "examples": [\n'
        f'    {{"en": "natural English example sentence", "ru": "точный русский перевод"}},\n'
        f'    {{"en": "second English example sentence", "ru": "точный русский перевод"}}\n'
        f'  ]\n'
        f'}}'
    )

    owns_client = client is None
    if owns_client:
        client = httpx.AsyncClient(timeout=AI_HTTP_TIMEOUT)

    try:
        if provider == "gemini":
            custom_model = model.strip()
            models_to_try: list[str] = []
            for candidate in ([custom_model] if custom_model else []) + list(GEMINI_FALLBACK_MODELS):
                if candidate and candidate not in models_to_try:
                    models_to_try.append(candidate)

            errors: list[str] = []
            for chosen_model in models_to_try:
                is_gemma = chosen_model.lower().startswith("gemma-")
                gen_config: dict[str, Any] = {"temperature": 0.3}
                if not is_gemma:
                    gen_config["responseMimeType"] = "application/json"

                url = GEMINI_URL_TMPL.format(model=chosen_model)
                payload = {
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": gen_config,
                }
                attempt_timeout = GEMMA_ATTEMPT_TIMEOUT if is_gemma else GEMINI_ATTEMPT_TIMEOUT

                try:
                    resp = await client.post(
                        url,
                        params={"key": api_key},
                        json=payload,
                        timeout=attempt_timeout,
                    )
                except Exception as exc:
                    errors.append(f"{chosen_model}: {exc}")
                    continue

                if resp.status_code in (401, 403):
                    raise AIProviderError(
                        f"Gemini API authorization error ({resp.status_code}): check your API key.",
                        status_code=resp.status_code,
                    )

                if resp.status_code >= 400:
                    errors.append(f"{chosen_model}: HTTP {resp.status_code}")
                    continue

                try:
                    body = resp.json()
                    candidates = body.get("candidates") or []
                    if not candidates:
                        raise ValueError("no candidates returned")
                    parts = (candidates[0].get("content") or {}).get("parts") or []
                    raw_text = "".join(
                        str(p.get("text") or "")
                        for p in parts
                        if isinstance(p, dict) and not p.get("thought") and isinstance(p.get("text"), str)
                    ).strip()
                    if not raw_text:
                        raise ValueError("empty response text")
                    parsed = _parse_json_response(raw_text)
                    if not parsed["contextualMeaning"] and not parsed["grammarInSentence"]:
                        raise ValueError("missing explanation fields")
                    parsed["modelUsed"] = chosen_model
                    return parsed
                except Exception as exc:
                    errors.append(f"{chosen_model}: parse error ({exc})")
                    continue

            raise AIProviderError(
                f"All Gemini models failed ({'; '.join(errors[-3:])})",
                status_code=502,
            )

        # OpenAI
        chosen_model = model.strip() or "gpt-4o-mini"
        payload = {
            "model": chosen_model,
            "temperature": 0.3,
            "response_format": {"type": "json_object"},
            "messages": [
                {
                    "role": "system",
                    "content": "You are an English-Russian dictionary and grammar tutor. Reply in strict JSON only.",
                },
                {"role": "user", "content": prompt},
            ],
        }
        resp = await client.post(
            OPENAI_URL,
            headers={"Authorization": f"Bearer {api_key}"},
            json=payload,
        )
        if resp.status_code >= 400:
            raise AIProviderError(
                f"OpenAI API error ({resp.status_code}): {resp.text[:240]}",
                status_code=502 if resp.status_code >= 500 else resp.status_code,
            )
        body = resp.json()
        choices = body.get("choices") or []
        if not choices:
            raise AIProviderError("OpenAI returned no choices.", status_code=502)
        raw_text = str((choices[0].get("message") or {}).get("content") or "")
        parsed = _parse_json_response(raw_text)
        parsed["modelUsed"] = chosen_model
        return parsed
    except AIProviderError:
        raise
    except Exception as exc:
        raise AIProviderError(f"AI explanation failed: {exc}", status_code=502) from exc
    finally:
        if owns_client:
            await client.aclose()

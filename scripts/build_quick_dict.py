#!/usr/bin/env python3
"""
Folio — Offline Quick English-to-Russian Dictionary Builder
Generates a compact, high-coverage (~8,500 words) JSON dictionary at
web/data/quick-dict.json for 0ms instant word translation in the reader.

Usage:
    python scripts/build_quick_dict.py [--target 8500] [--out web/data/quick-dict.json]
"""

import argparse
import asyncio
import gzip
import json
import pathlib
import re
import sys
import time
from typing import Dict, List, Set, Tuple

import httpx

GOOGLE_10K_URL = (
    "https://raw.githubusercontent.com/first20hours/google-10000-english/"
    "master/google-10000-english-no-swears.txt"
)
FREQ_50K_URL = (
    "https://raw.githubusercontent.com/hermitdave/FrequencyWords/"
    "master/content/2018/en/en_50k.txt"
)
TRANSLATE_URL = "https://translate.googleapis.com/translate_a/single"

VALID_TWO_LETTER = {
    "am", "an", "as", "at", "be", "by", "do", "go", "he", "hi", "if", "in",
    "is", "it", "me", "my", "no", "of", "oh", "ok", "on", "or", "ox", "so",
    "to", "up", "us", "we",
}

WEB_NOISE = {
    "www", "http", "https", "html", "htm", "php", "asp", "aspx", "jsp", "css",
    "xml", "json", "pdf", "jpg", "jpeg", "png", "gif", "svg", "mp3", "mp4",
    "avi", "zip", "rar", "exe", "dll", "url", "uri", "com", "org", "net",
    "edu", "gov", "mil", "int", "nbsp", "mailto", "href", "src", "img", "div",
    "span", "ebay", "amazon", "yahoo", "google", "msn", "aol", "ibm", "dell",
    "sony", "hp", "bmw", "intel", "cisco", "oracle", "linux", "unix", "mysql",
    "dvd", "cd", "usb", "lcd", "led", "gps", "pda", "cpu", "ram", "rom",
    "faq", "ceo", "cfo", "cto", "isbn", "issn", "utc", "gmt", "est", "pst",
    "lol", "omg", "wtf", "idk", "tbh", "brb", "btw", "imo", "imho", "fyi",
    "aka", "etc", "inc", "ltd", "llc", "corp", "dept", "misc", "approx",
}

# Hand-curated concise Russian glosses for polysemous / high-frequency literary words
CURATED_GLOSSES: Dict[str, str] = {
    "a": "неоп. артикль (один, какой-то)",
    "an": "неоп. артикль (перед гласной)",
    "the": "опред. артикль (этот, тот самый)",
    "am": "есть, являюсь (форма be)",
    "is": "есть, является (форма be)",
    "are": "есть, являются (форма be)",
    "was": "был, была, было",
    "were": "были, был",
    "been": "был, бывал (V3 от be)",
    "being": "будучи, существо",
    "stand": "стоять, выдерживать",
    "stood": "стоял, стояли",
    "pale": "бледный",
    "horse": "лошадь, конь",
    "window": "окно",
    "suddenly": "внезапно, вдруг",
    "whispered": "прошептал, шептал",
    "whisper": "шептать, шёпот",
    "though": "хотя, однако",
    "although": "хотя, несмотря на то что",
    "however": "однако, тем не менее",
    "remember": "помнить, вспоминать",
    "believe": "верить, полагать",
    "strange": "странный, незнакомый",
    "dark": "тёмный, темнота",
    "quiet": "тихий, спокойный",
    "rose": "роза; поднялся (V2 от rise)",
    "still": "всё ещё; тихий, неподвижный",
    "kind": "добрый; вид, род",
    "watch": "смотреть; наручные часы",
    "spring": "весна; родник; прыгнуть",
    "bear": "нести, выносить; медведь",
    "bore": "нёс, терпел; наскучить",
    "born": "рождённый",
    "light": "свет; лёгкий; зажечь",
    "lit": "зажёг, освещённый",
    "well": "хорошо; колодец; ну",
    "fine": "прекрасный; тонкий; штраф",
    "fair": "справедливый; светлый; ярмарка",
    "dear": "дорогой, милый",
    "pretty": "милый, хорошенький; довольно",
    "mean": "означать, иметь в виду; скупой",
    "meant": "означал, имел в виду",
    "mind": "разум, ум; возражать",
    "miss": "скучать; пропустить; мисс",
    "left": "левый; ушёл, оставил",
    "right": "правый; правильный; право",
    "lie": "лежать; лгать, ложь",
    "lay": "класть; лежал (V2 от lie)",
    "lain": "лежал (V3 от lie)",
    "fall": "падать; осень",
    "fell": "упал, пал",
    "plain": "простой, ясный; равнина",
    "present": "подарок; настоящий; представлять",
    "second": "второй; секунда",
    "point": "точка, смысл; указывать",
    "matter": "дело, вопрос; иметь значение",
    "order": "порядок; приказ; заказывать",
    "course": "курс, ход, течение",
    "sense": "чувство, смысл",
    "case": "случай, дело; футляр",
    "way": "путь, дорога; способ",
    "wound": "рана, ранить; завёл (часы)",
    "ground": "земля, почва; молотый",
    "bound": "связанный; направляющийся",
    "saw": "видел (V2 от see); пила",
    "thought": "думал; мысль",
    "leaves": "листья; уходит, оставляет",
    "lives": "жизни; живёт",
    "might": "мог бы, возможно; мощь",
    "may": "может быть, можно; май",
    "will": "будет (буд. время); воля",
    "would": "бы (сослаг.); бывало",
    "should": "следует, должен",
    "could": "мог, мог бы",
    "can": "мочь, уметь; банка",
    "must": "должен, обязан",
    "just": "просто, только что; справедливый",
    "even": "даже; ровный, чётный",
    "hard": "тяжёлый, твёрдый; усердно",
    "fast": "быстрый, быстро; крепко",
    "close": "закрыть; близкий, близко",
    "free": "свободный; бесплатный",
    "clear": "ясный, чистый; расчистить",
    "long": "длинный, долгий; тосковать",
    "late": "поздний, поздно; покойный",
    "draw": "рисовать; тянуть, тащить",
    "drew": "рисовал; потянул, вытащил",
    "drawn": "нарисованный; вытянутый",
    "found": "нашёл, найденный; основывать",
    "felt": "чувствовал; войлок",
    "shot": "выстрелил; выстрел",
    "bit": "кусочек, немного; укусил",
    "set": "ставить, задавать; набор",
    "run": "бежать; управлять",
    "ran": "бежал, побежал",
    "went": "пошёл, ходил, уехал",
    "gone": "ушёл, ушедший, исчезнувший",
    "got": "получил, стал",
    "took": "взял, принял",
    "taken": "взятый, принятый",
    "made": "сделал, созданный",
    "gave": "дал, подарил",
    "given": "данный, подаренный",
    "came": "пришёл, приехал",
    "knew": "знал, узнал",
    "known": "известный, знал",
    "told": "сказал, рассказал",
    "said": "сказал, говорил",
    "held": "держал, удерживал",
    "kept": "хранил, продолжал",
    "brought": "принёс, привёл",
    "bought": "купил, купленный",
    "sold": "продал, проданный",
    "heard": "слышал, услышал",
    "spoke": "говорил, сказал",
    "spoken": "сказанный, разговорный",
    "wrote": "написал, писал",
    "written": "написанный",
    "wept": "плакал, рыдал",
    "sang": "пел, спел",
    "sung": "спетый",
    "flew": "летел, полетел",
    "flown": "летал, улетел",
    "grew": "рос, вырос, стал",
    "grown": "выросший, взрослый",
    "shone": "сиял, светил",
    "rather": "довольно; скорее, вернее",
    "quite": "вполне, довольно, совсем",
    "merely": "лишь, просто, только",
    "barely": "едва, еле-еле",
    "scarcely": "едва ли, почти не",
    "indeed": "действительно, в самом деле",
    "perhaps": "возможно, может быть",
    "almost": "почти",
    "already": "уже",
    "yet": "ещё; однако, всё же",
    "while": "пока, в то время как",
    "since": "с тех пор как; поскольку",
    "until": "до тех пор пока не",
    "unless": "если не",
    "whether": "ли, будь то",
    "whereas": "тогда как, в то время как",
    "therefore": "поэтому, следовательно",
    "moreover": "более того, кроме того",
    "meanwhile": "тем временем",
    "nevertheless": "тем не менее, всё же",
    "besides": "кроме того, помимо",
    "beneath": "под, ниже",
    "beyond": "за пределами, сверх",
    "within": "внутри, в пределах",
    "throughout": "на протяжении всего, повсюду",
    "towards": "по направлению к, к",
    "neither": "ни один из двух, также не",
    "either": "любой из двух; также (в отриц.)",
}

SPOT_CHECK_WORDS = [
    "stand", "stood", "pale", "horse", "window", "suddenly", "whispered",
    "though", "however", "remember", "believe", "strange", "dark", "quiet",
    "rose", "nightingale", "bought", "gift", "mirror", "beautiful",
    "wonderful", "garden", "silver", "golden", "tears", "love", "heart",
]

CYRILLIC_RE = re.compile(r"[а-яА-ЯёЁ]")
ALPHA_WORD_RE = re.compile(r"^[a-z]{2,20}$")


def extract_morphology_words(repo_root: pathlib.Path) -> Tuple[List[str], Dict[str, str]]:
    """Extract all irregular verb forms and base Russian glosses from web/js/morphology.js."""
    morph_path = repo_root / "web" / "js" / "morphology.js"
    words: List[str] = []
    glosses: Dict[str, str] = {}
    if not morph_path.exists():
        return words, glosses

    src = morph_path.read_text(encoding="utf-8")
    m = re.search(r"const RAW_IRREGULAR_VERBS = \[(.*?)\];", src, re.S)
    if not m:
        return words, glosses

    for line in m.group(1).splitlines():
        parts = re.findall(r"'([^']*)'", line)
        if len(parts) >= 4:
            base, past, part, ru = parts[0], parts[1], parts[2], parts[3]
            if ALPHA_WORD_RE.match(base):
                words.append(base)
                if ru and base not in glosses:
                    glosses[base] = ru.strip()
            for form_field in (past, part):
                for variant in form_field.split("/"):
                    v = variant.strip().lower()
                    if ALPHA_WORD_RE.match(v):
                        words.append(v)
    return words, glosses


def extract_demo_book_words(repo_root: pathlib.Path) -> List[str]:
    """Extract every unique English word from web/js/demo-books.js so demo books have 100% 0ms coverage."""
    demo_path = repo_root / "web" / "js" / "demo-books.js"
    if not demo_path.exists():
        return []
    src = demo_path.read_text(encoding="utf-8")
    # Pull string contents from "text": "..." / text: '...' / "title": "..."
    found: List[str] = []
    seen: Set[str] = set()
    for match in re.finditer(r"[\"']?(?:text|title)[\"']?\s*:\s*(['\"`])((?:\\.|(?!\1).)*?)\1", src, re.S):
        snippet = match.group(2)
        for token in re.findall(r"[A-Za-z]{2,20}", snippet):
            w = token.lower()
            if w not in seen and ALPHA_WORD_RE.match(w):
                if len(w) == 2 and w not in VALID_TWO_LETTER:
                    continue
                seen.add(w)
                found.append(w)
    return found


def is_clean_word(w: str) -> bool:
    if not ALPHA_WORD_RE.match(w):
        return False
    if len(w) == 2 and w not in VALID_TWO_LETTER:
        return False
    if w in WEB_NOISE:
        return False
    # Filter repeated same-letter junk like aaa, hmmmmm
    if len(set(w)) == 1:
        return False
    # Must contain at least one vowel or y (except a few real words)
    if not re.search(r"[aeiouy]", w) and w not in {"nth", "shh"}:
        return False
    return True


async def fetch_word_lists(client: httpx.AsyncClient) -> Tuple[List[str], List[str]]:
    r1, r2 = await asyncio.gather(
        client.get(FREQ_50K_URL, timeout=20.0),
        client.get(GOOGLE_10K_URL, timeout=20.0),
    )
    r1.raise_for_status()
    r2.raise_for_status()

    freq50k: List[str] = []
    for line in r1.text.splitlines():
        parts = line.strip().split()
        if not parts:
            continue
        w = parts[0].lower()
        if is_clean_word(w):
            freq50k.append(w)

    google10k: List[str] = []
    for line in r2.text.splitlines():
        w = line.strip().lower()
        if is_clean_word(w):
            google10k.append(w)

    return freq50k, google10k


def build_candidate_vocabulary(
    repo_root: pathlib.Path,
    freq50k: List[str],
    google10k: List[str],
    target_count: int,
) -> Tuple[List[str], Dict[str, str]]:
    demo_words = extract_demo_book_words(repo_root)
    morph_words, morph_glosses = extract_morphology_words(repo_root)

    google_set = set(google10k)
    freq_top25k = freq50k[:25000]

    ordered: List[str] = []
    seen: Set[str] = set()

    def add_all(items: List[str], cap: int = 0) -> None:
        for w in items:
            if cap and len(ordered) >= cap:
                break
            if w not in seen and is_clean_word(w):
                seen.add(w)
                ordered.append(w)

    # 1. Guaranteed priority coverage: curated glosses, demo books, irregular verbs
    add_all(list(CURATED_GLOSSES.keys()))
    add_all(demo_words)
    add_all(morph_words)

    # 2. High-confidence intersection of conversational/literary freq50k & google10k
    intersection = [w for w in freq_top25k if w in google_set]
    add_all(intersection, cap=target_count)

    # 3. Fill remaining slots with top prose words from freq50k (great literary coverage)
    add_all(freq50k[:15000], cap=target_count)

    # 4. Fill any remaining from google10k
    add_all(google10k, cap=target_count)

    return ordered, morph_glosses


def clean_ru_translation(ru: str) -> str:
    s = ru.strip()
    s = re.sub(r"^[•\-\*\d\)\.\s]+", "", s).strip()
    s = s.rstrip(".;,!?").strip()
    s = re.sub(r"\s+", " ", s)
    # Lowercase leading Cyrillic capital when Google capitalizes standalone word
    if s and "А" <= s[0] <= "Я":
        # Keep acronyms/all-caps untouched if length <= 3
        if not (len(s) <= 3 and s.isupper()):
            s = s[0].lower() + s[1:]
    return s


async def translate_batch(
    client: httpx.AsyncClient,
    sem: asyncio.Semaphore,
    words: List[str],
    stats: Dict[str, int],
) -> Dict[str, str]:
    """Translate a batch of words with strict 1:1 line count verification; recursively splits on mismatch."""
    if not words:
        return {}

    payload = "\n".join(words)
    for attempt in range(4):
        try:
            async with sem:
                resp = await client.get(
                    TRANSLATE_URL,
                    params={
                        "client": "gtx",
                        "sl": "en",
                        "tl": "ru",
                        "dt": "t",
                        "q": payload,
                    },
                    timeout=15.0,
                )
            stats["requests"] += 1
            if resp.status_code == 429:
                await asyncio.sleep(1.5 * (attempt + 1))
                continue
            resp.raise_for_status()
            data = resp.json()
            if not isinstance(data, list) or not data or not isinstance(data[0], list):
                await asyncio.sleep(0.5 * (attempt + 1))
                continue

            joined = "".join(
                seg[0] for seg in data[0] if isinstance(seg, list) and seg and isinstance(seg[0], str)
            )
            lines = [line.strip() for line in joined.splitlines()]

            if len(lines) == len(words):
                out: Dict[str, str] = {}
                for en, raw_ru in zip(words, lines):
                    ru = clean_ru_translation(raw_ru)
                    if ru and CYRILLIC_RE.search(ru):
                        out[en] = ru
                return out

            # Line count mismatch -> split batch cleanly to guarantee 100% 1:1 alignment!
            stats["splits"] += 1
            if len(words) == 1:
                ru = clean_ru_translation(joined.replace("\n", " "))
                return {words[0]: ru} if (ru and CYRILLIC_RE.search(ru)) else {}
            mid = len(words) // 2
            left, right = await asyncio.gather(
                translate_batch(client, sem, words[:mid], stats),
                translate_batch(client, sem, words[mid:], stats),
            )
            merged = {}
            merged.update(left)
            merged.update(right)
            return merged
        except Exception:
            await asyncio.sleep(0.6 * (attempt + 1))

    # Final fallback: split if > 1
    if len(words) > 1:
        mid = len(words) // 2
        left, right = await asyncio.gather(
            translate_batch(client, sem, words[:mid], stats),
            translate_batch(client, sem, words[mid:], stats),
        )
        return {**left, **right}
    return {}


async def build_dictionary(repo_root: pathlib.Path, target_count: int, concurrency: int) -> Dict[str, str]:
    t0 = time.time()
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        )
    }
    limits = httpx.Limits(max_connections=concurrency + 4, max_keepalive_connections=concurrency)

    async with httpx.AsyncClient(headers=headers, limits=limits, follow_redirects=True) as client:
        print("Fetching English frequency lists...", flush=True)
        freq50k, google10k = await fetch_word_lists(client)
        vocab, morph_glosses = build_candidate_vocabulary(repo_root, freq50k, google10k, target_count)
        print(
            f"Selected {len(vocab)} unique clean English words "
            f"(freq50k={len(freq50k)}, google10k={len(google10k)}, morph_glosses={len(morph_glosses)})",
            flush=True,
        )

        # Skip words already covered by hand-curated glosses
        to_translate = [w for w in vocab if w not in CURATED_GLOSSES]
        batch_size = 40
        batches = [to_translate[i : i + batch_size] for i in range(0, len(to_translate), batch_size)]

        sem = asyncio.Semaphore(concurrency)
        stats = {"requests": 0, "splits": 0}
        result: Dict[str, str] = {}

        print(f"Translating {len(to_translate)} words in {len(batches)} verified batches...", flush=True)
        completed = 0
        # Process in waves so we stay polite to Google Translate and report progress
        wave_size = concurrency * 3
        for start in range(0, len(batches), wave_size):
            wave = batches[start : start + wave_size]
            wave_results = await asyncio.gather(
                *(translate_batch(client, sem, b, stats) for b in wave)
            )
            for chunk_map in wave_results:
                result.update(chunk_map)
            completed += len(wave)
            if completed % 60 == 0 or completed == len(batches):
                print(
                    f"  Progress: {completed}/{len(batches)} batches "
                    f"({len(result)} translated, {stats['splits']} splits, {time.time() - t0:.1f}s)",
                    flush=True,
                )

    # Merge curated irregular verb glosses (richer 2-variant Russian meanings for base verbs)
    for base, ru in morph_glosses.items():
        if base in CURATED_GLOSSES:
            continue
        existing = result.get(base, "")
        # Prefer curated irregular verb gloss when Google gave only a single word or missed it
        if not existing or ("," not in existing and len(ru) <= 36):
            result[base] = ru

    # Overlay hand-curated high-frequency literary/polysemous glosses
    for en, ru in CURATED_GLOSSES.items():
        result[en] = ru

    # Sort deterministically for compact diffs & optimal gzip
    sorted_dict = {k: result[k] for k in sorted(result.keys()) if result[k]}
    elapsed = time.time() - t0
    print(
        f"Done in {elapsed:.1f}s: {len(sorted_dict)} entries, "
        f"{stats['requests']} HTTP requests, {stats['splits']} alignment splits.",
        flush=True,
    )
    return sorted_dict


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Folio offline quick EN->RU dictionary.")
    parser.add_argument("--target", type=int, default=8500, help="Target word count (default: 8500)")
    parser.add_argument("--concurrency", type=int, default=8, help="Concurrent batch requests (default: 8)")
    parser.add_argument(
        "--out",
        type=str,
        default="web/data/quick-dict.json",
        help="Output JSON path relative to repo root or absolute",
    )
    args = parser.parse_args()

    repo_root = pathlib.Path(__file__).resolve().parent.parent
    out_path = pathlib.Path(args.out)
    if not out_path.is_absolute():
        out_path = repo_root / out_path

    quick_dict = asyncio.run(build_dictionary(repo_root, args.target, args.concurrency))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    raw_json = json.dumps(quick_dict, ensure_ascii=False, separators=(",", ":"))
    out_path.write_text(raw_json, encoding="utf-8")

    raw_bytes = raw_json.encode("utf-8")
    gz_bytes = gzip.compress(raw_bytes, compresslevel=9)
    print(
        f"Wrote {out_path} — {len(quick_dict)} words, "
        f"{len(raw_bytes) / 1024:.1f} KB raw, {len(gz_bytes) / 1024:.1f} KB gzipped.",
        flush=True,
    )

    print("\nSpot-check:")
    missing = []
    for w in SPOT_CHECK_WORDS:
        val = quick_dict.get(w)
        print(f"  {w:14s} -> {val or 'MISSING!'}")
        if not val:
            missing.append(w)

    if len(quick_dict) < 6000:
        print(f"ERROR: Dictionary too small ({len(quick_dict)} < 6000)", file=sys.stderr)
        return 1
    if missing:
        print(f"ERROR: Missing spot-check words: {missing}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

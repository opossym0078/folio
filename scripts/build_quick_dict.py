#!/usr/bin/env python3
"""
Folio — Offline Quick English-to-Russian Multi-Meaning + IPA Dictionary Builder
Generates a compact, high-coverage (~12,000 words) JSON dictionary at
web/data/quick-dict.json in pipe-delimited format:
    "main|alt1, alt2, alt3|/ipa/"
for 0ms instant multi-meaning translation + IPA in the reader.

Sources (all public / open-source):
  - Mueller 7th Edition EN->RU Dictionary (48,000+ multi-meaning entries)
  - open-dict-data/ipa-dict en_US.txt & en_UK.txt (125,000+ exact IPAs)
  - FrequencyWords en_50k + google-10000-english-no-swears
  - Local web/js/demo-books.js & web/js/morphology.js
  - Existing web/data/quick-dict.json (modern primary anchors) + Google gtx fallback

Usage:
    python scripts/build_quick_dict.py [--target 12000] [--out web/data/quick-dict.json]
"""

import argparse
import asyncio
import gzip
import json
import os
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
MUELLER7_URL = (
    "https://raw.githubusercontent.com/krvkir/cldict-mueller/"
    "master/dict/mueller7/mueller7.dict"
)
IPA_US_URL = (
    "https://raw.githubusercontent.com/open-dict-data/ipa-dict/"
    "master/data/en_US.txt"
)
IPA_UK_URL = (
    "https://raw.githubusercontent.com/open-dict-data/ipa-dict/"
    "master/data/en_UK.txt"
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

# Editorial-grade curated multi-meaning glosses for high-frequency & polysemous words
# Format: word -> (main, [alt1, alt2, ...])
CURATED_MULTI: Dict[str, Tuple[str, List[str]]] = {
    "a": ("неоп. артикль", ["один", "какой-то"]),
    "an": ("неоп. артикль", ["один (перед гласной)"]),
    "the": ("опред. артикль", ["этот", "тот самый"]),
    "am": ("есть", ["являюсь (форма be)"]),
    "is": ("есть", ["является (форма be)"]),
    "are": ("есть", ["являются (форма be)"]),
    "was": ("был", ["была", "было"]),
    "were": ("были", ["был (мн. ч. / you)"]),
    "been": ("был", ["бывал (V3 от be)"]),
    "being": ("существо", ["будучи", "бытие"]),
    "friend": ("друг", ["приятель", "подруга", "сторонник"]),
    "stand": ("стоять", ["выдерживать", "терпеть", "стойка"]),
    "stood": ("стоял", ["стояли", "выдержал"]),
    "pale": ("бледный", ["тусклый", "слабый", "бледнеть"]),
    "horse": ("лошадь", ["конь", "конный"]),
    "window": ("окно", ["витрина", "оконный"]),
    "suddenly": ("внезапно", ["вдруг", "неожиданно"]),
    "whispered": ("прошептал", ["шептал", "тихий"]),
    "whisper": ("шептать", ["шёпот", "шелест"]),
    "though": ("хотя", ["однако", "несмотря на"]),
    "although": ("хотя", ["несмотря на то что"]),
    "however": ("однако", ["тем не менее", "как бы ни"]),
    "remember": ("помнить", ["вспоминать", "запомнить"]),
    "believe": ("верить", ["полагать", "считать"]),
    "strange": ("странный", ["незнакомый", "чужой", "удивительный"]),
    "dark": ("тёмный", ["темнота", "мрачный", "смуглый"]),
    "quiet": ("тихий", ["спокойный", "тишина", "успокоить"]),
    "make": ("делать", ["создавать", "заставлять", "составлять"]),
    "run": ("бежать", ["управлять", "работать", "пробежка"]),
    "light": ("свет", ["лёгкий", "светлый", "зажечь"]),
    "lit": ("зажёг", ["освещённый", "горел"]),
    "mind": ("разум", ["ум", "возражать", "память"]),
    "kind": ("добрый", ["вид", "род", "любезный"]),
    "mean": ("означать", ["иметь в виду", "скупой", "подлый"]),
    "meant": ("означал", ["имел в виду", "предназначался"]),
    "right": ("правый", ["правильный", "право", "прямо"]),
    "left": ("левый", ["ушёл", "оставил", "оставшийся"]),
    "leave": ("уходить", ["оставлять", "покидать", "отпуск"]),
    "hold": ("держать", ["удерживать", "проводить", "владеть"]),
    "held": ("держал", ["удерживал", "проводил"]),
    "bear": ("нести", ["выносить", "терпеть", "медведь"]),
    "bore": ("нёс", ["терпел", "наскучить", "скука"]),
    "born": ("рождённый", ["прирождённый"]),
    "draw": ("рисовать", ["тянуть", "привлекать", "ничья"]),
    "drew": ("рисовал", ["потянул", "вытащил", "привлёк"]),
    "drawn": ("нарисованный", ["вытянутый", "измождённый"]),
    "cast": ("бросать", ["отливать", "актёрский состав", "оттенок"]),
    "break": ("ломать", ["разбивать", "перерыв", "прерывать"]),
    "broke": ("сломал", ["разбил", "разорённый"]),
    "broken": ("сломанный", ["разбитый", "нарушенный"]),
    "set": ("ставить", ["устанавливать", "набор", "садиться (о солнце)"]),
    "turn": ("поворачивать", ["поворот", "очередь", "превращаться"]),
    "matter": ("дело", ["вопрос", "иметь значение", "материя"]),
    "reason": ("причина", ["разум", "рассудок", "основание"]),
    "interest": ("интерес", ["заинтересованность", "выгода", "проценты"]),
    "rose": ("роза", ["поднялся (V2 от rise)", "розовый"]),
    "still": ("всё ещё", ["тихий", "неподвижный", "однако"]),
    "watch": ("смотреть", ["наблюдать", "наручные часы", "караул"]),
    "spring": ("весна", ["родник", "пружина", "прыгнуть"]),
    "well": ("хорошо", ["колодец", "здоровый", "ну"]),
    "fine": ("прекрасный", ["тонкий", "мелкий", "штраф"]),
    "fair": ("справедливый", ["светлый", "прекрасный", "ярмарка"]),
    "dear": ("дорогой", ["милый", "глубокоуважаемый"]),
    "pretty": ("милый", ["хорошенький", "довольно"]),
    "miss": ("скучать", ["пропустить", "промахнуться", "мисс"]),
    "lie": ("лежать", ["лгать", "ложь", "располагаться"]),
    "lay": ("класть", ["положить", "лежал (V2 от lie)"]),
    "lain": ("лежал", ["пролежал (V3 от lie)"]),
    "fall": ("падать", ["падение", "осень", "убывать"]),
    "fell": ("упал", ["пал", "опустился"]),
    "plain": ("простой", ["ясный", "равнина", "обычный"]),
    "present": ("подарок", ["настоящий", "присутствующий", "представлять"]),
    "second": ("второй", ["секунда", "мгновение", "поддержать"]),
    "point": ("точка", ["смысл", "указывать", "момент"]),
    "order": ("порядок", ["приказ", "заказывать", "орден"]),
    "course": ("курс", ["ход", "течение", "блюдо"]),
    "sense": ("чувство", ["смысл", "ощущать", "здравый смысл"]),
    "case": ("случай", ["дело", "футляр", "чемодан"]),
    "way": ("путь", ["дорога", "способ", "направление"]),
    "wound": ("рана", ["ранить", "завёл (часы)", "обвил"]),
    "ground": ("земля", ["почва", "основание", "молотый"]),
    "bound": ("связанный", ["направляющийся", "граница", "прыжок"]),
    "saw": ("видел", ["увидел (V2 от see)", "пила", "пилить"]),
    "thought": ("думал", ["мысль", "мнение", "размышление"]),
    "leaves": ("листья", ["уходит", "оставляет"]),
    "lives": ("жизни", ["живёт", "проживает"]),
    "brand": ("бренд", ["марка", "клеймо", "сорт"]),
    "might": ("мог бы", ["возможно", "мощь", "сила"]),
    "may": ("может быть", ["можно", "май"]),
    "will": ("будет", ["воля", "желание", "завещание"]),
    "would": ("бы", ["хотел бы", "бывало"]),
    "should": ("следует", ["должен", "следовало бы"]),
    "could": ("мог", ["мог бы", "умел"]),
    "can": ("мочь", ["уметь", "банка", "консервировать"]),
    "must": ("должен", ["обязан", "необходимо"]),
    "just": ("просто", ["только что", "справедливый", "именно"]),
    "even": ("даже", ["ровный", "чётный", "выравнивать"]),
    "hard": ("тяжёлый", ["твёрдый", "трудный", "усердно"]),
    "fast": ("быстрый", ["быстро", "крепкий", "пост"]),
    "close": ("закрыть", ["близкий", "близко", "конец"]),
    "free": ("свободный", ["бесплатный", "освобождать"]),
    "clear": ("ясный", ["чистый", "прозрачный", "расчистить"]),
    "long": ("длинный", ["долгий", "давно", "тосковать"]),
    "late": ("поздний", ["поздно", "опоздавший", "покойный"]),
    "found": ("нашёл", ["найденный", "основывать"]),
    "felt": ("чувствовал", ["ощутил", "войлок", "фетр"]),
    "shot": ("выстрелил", ["выстрел", "снимок", "попытка"]),
    "bit": ("кусочек", ["немного", "укусил (V2 от bite)"]),
    "ran": ("бежал", ["побежал", "управлял"]),
    "went": ("пошёл", ["ходил", "уехал", "прошёл"]),
    "gone": ("ушёл", ["ушедший", "исчезнувший"]),
    "got": ("получил", ["стал", "достал", "понял"]),
    "took": ("взял", ["принял", "отнял", "повёл"]),
    "taken": ("взятый", ["принятый", "занятый"]),
    "made": ("сделал", ["созданный", "заставил"]),
    "gave": ("дал", ["подарил", "отдал", "передал"]),
    "given": ("данный", ["подаренный", "учитывая"]),
    "came": ("пришёл", ["приехал", "наступил"]),
    "knew": ("знал", ["узнал", "понимал"]),
    "known": ("известный", ["знакомый", "знал"]),
    "told": ("сказал", ["рассказал", "велел"]),
    "said": ("сказал", ["говорил", "упомянутый"]),
    "kept": ("хранил", ["продолжал", "держал"]),
    "brought": ("принёс", ["привёл", "вызвал"]),
    "bought": ("купил", ["купленный", "приобрёл"]),
    "sold": ("продал", ["проданный"]),
    "heard": ("слышал", ["услышал", "выслушал"]),
    "spoke": ("говорил", ["сказал", "выступал"]),
    "spoken": ("сказанный", ["разговорный", "устный"]),
    "wrote": ("написал", ["писал", "сочинил"]),
    "written": ("написанный", ["письменный"]),
    "wept": ("плакал", ["рыдал", "оплакивал"]),
    "sang": ("пел", ["спел", "напевал"]),
    "sung": ("спетый", ["воспетый"]),
    "flew": ("летел", ["полетел", "промчался"]),
    "flown": ("летал", ["улетел", "перелетевший"]),
    "grew": ("рос", ["вырос", "стал", "вырастил"]),
    "grown": ("выросший", ["взрослый", "выращенный"]),
    "shone": ("сиял", ["светил", "блестел"]),
    "rather": ("довольно", ["скорее", "вернее", "охотнее"]),
    "quite": ("вполне", ["довольно", "совсем", "весьма"]),
    "merely": ("лишь", ["просто", "только"]),
    "barely": ("едва", ["еле-еле", "только что"]),
    "scarcely": ("едва ли", ["почти не", "едва"]),
    "indeed": ("действительно", ["в самом деле", "поистине"]),
    "perhaps": ("возможно", ["может быть", "пожалуй"]),
    "almost": ("почти", ["едва не", "чуть не"]),
    "already": ("уже", ["ранее"]),
    "yet": ("ещё", ["однако", "всё же", "пока"]),
    "while": ("пока", ["в то время как", "промежуток времени"]),
    "since": ("с тех пор как", ["поскольку", "так как"]),
    "until": ("до тех пор пока не", ["до", "вплоть до"]),
    "unless": ("если не", ["пока не", "разве что"]),
    "whether": ("ли", ["будь то", "неважно"]),
    "whereas": ("тогда как", ["между тем как", "в то время как"]),
    "therefore": ("поэтому", ["следовательно", "потому"]),
    "moreover": ("более того", ["кроме того", "сверх того"]),
    "meanwhile": ("тем временем", ["между тем"]),
    "nevertheless": ("тем не менее", ["всё же", "однако"]),
    "besides": ("кроме того", ["помимо", "к тому же"]),
    "beneath": ("под", ["ниже", "внизу"]),
    "beyond": ("за пределами", ["сверх", "по ту сторону"]),
    "within": ("внутри", ["в пределах", "в течение"]),
    "throughout": ("на протяжении всего", ["повсюду", "насквозь"]),
    "towards": ("по направлению к", ["к", "в отношении"]),
    "neither": ("ни один из двух", ["также не", "ни"]),
    "either": ("любой из двух", ["или", "также (в отриц.)"]),
}

SPOT_CHECK_WORDS = [
    "friend", "stand", "stood", "pale", "horse", "window", "make", "run",
    "light", "mind", "strange", "kind", "mean", "right", "leave", "hold",
    "bear", "draw", "cast", "break", "set", "turn", "matter", "reason",
    "interest", "suddenly", "whispered", "though", "however", "remember",
    "believe", "dark", "quiet", "rose", "nightingale",
]

CYRILLIC_RE = re.compile(r"[а-яА-ЯёЁ]")
ALPHA_WORD_RE = re.compile(r"^[a-z]{2,20}$")
CYR_CLEAN_RE = re.compile(r"^[а-яё][а-яё\s\-]{1,26}$")

SKIP_DOMAIN_RE = re.compile(
    r"_(?:уст|ист|геральд|шотл|диал|библ|арх|редк|вульг|жарг|груз|миф|рел|церк|астр|бот|зоол|геол|хим|анат|горн|полигр|текст|охот|карт|шахм|муз|театр|ав|мор|воен|тех|мат|физ|эл|мед|юр|фин|ком|эк|биол|лингв|грам|с\.-х|ж\.-д|спорт|кин|кино|фото|радио|стр|типогр|метал|политич|дип|парл|сл|детск)\."
)

BAD_START_WORDS = {
    "и", "или", "но", "а", "что", "чтобы", "кто", "где", "когда", "как", "если",
    "которого", "которой", "которому", "который", "которая", "которое", "которые",
    "себе", "себя", "его", "её", "их", "свой", "своего", "своей", "своих",
    "при", "для", "без", "под", "над", "про", "из", "от", "до", "после", "перед",
    "не", "ни", "ли", "же", "бы", "вот", "это", "этот", "эта", "эти", "такой",
    "тот", "та", "те", "весь", "вся", "всё", "все", "один", "одна", "одно",
    "так", "там", "тут", "здесь", "теперь", "тогда", "очень", "только",
}

BAD_END_WORDS = {
    "в", "во", "на", "с", "со", "к", "ко", "о", "об", "от", "по", "из", "за",
    "для", "при", "под", "над", "у", "и", "или", "не", "как", "что", "а", "но",
    "кем-л", "чем-л", "кого-л", "чего-л", "кому-л", "чему-л", "себе", "себя", "бы",
}


def get_source_cache_dir() -> pathlib.Path:
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        d = pathlib.Path(local_app) / "FolioReader" / "dict_sources"
    else:
        d = pathlib.Path.home() / ".cache" / "folio_dict_sources"
    d.mkdir(parents=True, exist_ok=True)
    return d


def is_clean_word(w: str) -> bool:
    if not ALPHA_WORD_RE.match(w):
        return False
    if len(w) == 2 and w not in VALID_TWO_LETTER:
        return False
    if w in WEB_NOISE:
        return False
    if len(set(w)) == 1:
        return False
    if not re.search(r"[aeiouy]", w) and w not in {"nth", "shh"}:
        return False
    return True


def clean_ipa(raw: str) -> str:
    """Normalize IPA string for universal clean rendering across system/Google fonts."""
    s = raw.split(",")[0].strip()
    s = s.replace("ɫ", "l").replace("ɹ", "r").replace("ɡ", "g").replace("ɚ", "ər")
    if not s.startswith("/"):
        s = "/" + s.strip("[]/") + "/"
    inner = s[1:-1]
    # Replace unstressed ɝ (after an earlier primary stress) with ər, stressed ɝ with ɜr
    if "ɝ" in inner:
        stress_idx = inner.find("ˈ")
        parts = []
        for idx, ch in enumerate(inner):
            if ch == "ɝ":
                if stress_idx != -1 and idx > stress_idx + 2:
                    parts.append("ər")
                else:
                    parts.append("ɜr")
            else:
                parts.append(ch)
        inner = "".join(parts)
    # Omit redundant primary stress mark on monosyllables
    if inner.startswith("ˈ") and len(re.findall(r"[aeiouæɑɔəɛɪʊʌɜ]+", inner)) <= 1:
        inner = inner[1:]
    return f"/{inner}/"


def load_ipa_map(path: pathlib.Path) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if "\t" not in line:
            continue
        w, tr = line.split("\t", 1)
        w = w.strip().lower()
        if w and w not in out:
            out[w] = clean_ipa(tr)
    return out


# ---------------------------------------------------------------------------
# Mueller 7th Edition Parser (clean multi-meaning extraction, zero markup)
# ---------------------------------------------------------------------------

def parse_mueller7_raw(path: pathlib.Path) -> Dict[str, str]:
    text = path.read_text(encoding="utf-8", errors="replace")
    entries: Dict[str, str] = {}
    cur_head = None
    cur_lines: List[str] = []
    for line in text.splitlines():
        if line and not line[0].isspace():
            if cur_head is not None:
                entries[cur_head] = "\n".join(cur_lines)
            cur_head = line.strip().lower()
            cur_lines = []
        elif cur_head is not None:
            cur_lines.append(line)
    if cur_head is not None:
        entries[cur_head] = "\n".join(cur_lines)
    return entries


def join_mueller_lines(body: str) -> List[str]:
    logical: List[str] = []
    for raw in body.splitlines():
        s = raw.strip()
        if not s:
            continue
        is_new_item = bool(re.match(r"^(?:_[IVX]+\b|\d+\.\s*_[a-z]+\.|\d+\)|[а-я]\)|◊|\[)", s))
        if is_new_item or not logical:
            logical.append(s)
        else:
            logical[-1] += " " + s
    return logical


def parse_clean_glosses_from_chunk(chunk: str) -> List[str]:
    s = chunk.strip()
    if not s:
        return []
    # Skip idiom blocks and idiom sub-bullets (а), б), в) mostly define multi-word idioms)
    if s.startswith("◊") or re.match(r"^[а-я]\)\s", s):
        return []
    s = s.split("◊", 1)[0]
    s = re.sub(r"^_[IVX]+\s*", "", s)
    s = re.sub(r"^\d+\.\s*", "", s)
    s = re.sub(r"^\d+\)\s*", "", s)
    s = re.sub(r"\[[^\]]*\]", " ", s)
    s = re.sub(r"\{[^}]*\}", " ", s)
    s = s.strip()
    if not s or s.startswith("=") or s.startswith("см.") or s.startswith("ср."):
        return []

    # Temporarily mask Mueller _tag. tokens so English example cutoff doesn't hit them
    masked = re.sub(r"_[A-Za-zа-яА-ЯёЁ\.\-]+", lambda m: "§§" + m.group(0)[1:] + "§§", s)
    # Cut right at the first English example phrase
    m_lat = re.search(
        r"(?:[;:]\s*|[,\s]\s*)(?:\"?[A-Za-z]{2,}\b|a\s+[a-z]{2,}\b|I\s+[a-z]{2,}\b)",
        masked,
    )
    if m_lat:
        masked = masked[: m_lat.start()]
    if ":" in masked:
        masked = masked.split(":", 1)[0]
    s = re.sub(r"§§([^§]+)§§", r"_\1", masked).strip()
    if not s:
        return []

    if SKIP_DOMAIN_RE.match(re.sub(r"^_[a-z]+\.\s*", "", s)):
        return []

    s = re.sub(r"\([^)]*\)", " ", s)

    pieces = re.split(r"[;,]", s)
    out: List[str] = []
    for p in pieces:
        p = p.strip()
        if not p or SKIP_DOMAIN_RE.search(p):
            continue
        p = re.sub(r"_[A-Za-zа-яА-ЯёЁ\.\-]+", " ", p)
        p = re.sub(
            r"\b(?:тж|обыкн|и т\.п|и т\.д|кем-л|чем-л|кого-л|чего-л|кому-л|чему-л|кого|чего)\b\.?",
            " ",
            p,
        )
        p = re.sub(r"[«»\"'!?:\[\](){}<>=]", " ", p)
        p = re.sub(r"\s+", " ", p).strip(" .-,;:")
        if not p or re.search(r"[A-Za-z0-9]", p):
            continue
        p_low = p.lower()
        if not CYR_CLEAN_RE.match(p_low):
            continue
        toks = p_low.split()
        if len(toks) > 3:
            continue
        if toks[0] in BAD_START_WORDS or toks[-1] in BAD_END_WORDS:
            continue
        if any(t.startswith("котор") for t in toks):
            continue
        if p_low not in out:
            out.append(p_low)
    return out


def extract_mueller_homonyms(body: str) -> List[List[List[str]]]:
    logical = join_mueller_lines(body)
    homonyms: List[List[List[str]]] = [[]]
    current_pos: List[str] = []
    for line in logical:
        if re.match(r"^_[IVX]+\b", line):
            if current_pos:
                homonyms[-1].append(current_pos)
                current_pos = []
            if homonyms[-1]:
                homonyms.append([])
        elif re.match(r"^\d+\.\s*_[a-z]+\.", line):
            if current_pos:
                homonyms[-1].append(current_pos)
                current_pos = []
        for g in parse_clean_glosses_from_chunk(line):
            if g not in current_pos:
                current_pos.append(g)
    if current_pos:
        homonyms[-1].append(current_pos)
    return [h for h in homonyms if h]


def extract_morphology_words(repo_root: pathlib.Path) -> Tuple[List[str], Dict[str, str]]:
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
    demo_path = repo_root / "web" / "js" / "demo-books.js"
    if not demo_path.exists():
        return []
    src = demo_path.read_text(encoding="utf-8")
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


def clean_ru_translation(ru: str) -> str:
    s = ru.strip()
    s = re.sub(r"^[•\-\*\d\)\.\s]+", "", s).strip()
    s = s.rstrip(".;,!?").strip()
    s = re.sub(r"\s+", " ", s)
    if s and "А" <= s[0] <= "Я":
        if not (len(s) <= 3 and s.isupper()):
            s = s[0].lower() + s[1:]
    return s


async def ensure_cached_file(client: httpx.AsyncClient, path: pathlib.Path, url: str) -> pathlib.Path:
    if path.exists() and path.stat().st_size > 1000:
        return path
    print(f"Downloading {path.name}...", flush=True)
    r = await client.get(url, timeout=45.0)
    r.raise_for_status()
    path.write_bytes(r.content)
    return path


async def fetch_word_lists(client: httpx.AsyncClient, cache_dir: pathlib.Path) -> Tuple[List[str], List[str]]:
    f50_path, g10_path = await asyncio.gather(
        ensure_cached_file(client, cache_dir / "en_50k.txt", FREQ_50K_URL),
        ensure_cached_file(client, cache_dir / "google10k.txt", GOOGLE_10K_URL),
    )

    freq50k: List[str] = []
    for line in f50_path.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.strip().split()
        if parts and is_clean_word(parts[0].lower()):
            freq50k.append(parts[0].lower())

    google10k: List[str] = []
    for line in g10_path.read_text(encoding="utf-8", errors="replace").splitlines():
        w = line.strip().lower()
        if is_clean_word(w):
            google10k.append(w)

    return freq50k, google10k


async def translate_batch(
    client: httpx.AsyncClient,
    sem: asyncio.Semaphore,
    words: List[str],
    stats: Dict[str, int],
) -> Dict[str, str]:
    if not words:
        return {}
    payload = "\n".join(words)
    for attempt in range(4):
        try:
            async with sem:
                resp = await client.get(
                    TRANSLATE_URL,
                    params={"client": "gtx", "sl": "en", "tl": "ru", "dt": "t", "q": payload},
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
            stats["splits"] += 1
            if len(words) == 1:
                ru = clean_ru_translation(joined.replace("\n", " "))
                return {words[0]: ru} if (ru and CYRILLIC_RE.search(ru)) else {}
            mid = len(words) // 2
            left, right = await asyncio.gather(
                translate_batch(client, sem, words[:mid], stats),
                translate_batch(client, sem, words[mid:], stats),
            )
            return {**left, **right}
        except Exception:
            await asyncio.sleep(0.6 * (attempt + 1))
    if len(words) > 1:
        mid = len(words) // 2
        left, right = await asyncio.gather(
            translate_batch(client, sem, words[:mid], stats),
            translate_batch(client, sem, words[mid:], stats),
        )
        return {**left, **right}
    return {}


def compose_entry_value(main: str, alts: List[str], ipa: str) -> str:
    """Compact pipe-delimited value: 'main|alt1, alt2, alt3|/ipa/' (max ~68 chars text)."""
    main_clean = main.replace("|", "").strip()
    if not main_clean:
        return ""
    kept_alts: List[str] = []
    total_len = len(main_clean)
    seen = {main_clean.lower().replace("ё", "е")}
    for a in alts:
        a_clean = a.replace("|", "").strip()
        if not a_clean:
            continue
        norm = a_clean.lower().replace("ё", "е")
        if norm in seen:
            continue
        if len(kept_alts) >= 3:
            break
        if total_len + len(a_clean) + 2 > 68:
            continue
        seen.add(norm)
        kept_alts.append(a_clean)
        total_len += len(a_clean) + 2

    alt_str = ", ".join(kept_alts)
    ipa_clean = ipa.replace("|", "").strip()

    if alt_str and ipa_clean:
        return f"{main_clean}|{alt_str}|{ipa_clean}"
    if ipa_clean:
        return f"{main_clean}||{ipa_clean}"
    if alt_str:
        return f"{main_clean}|{alt_str}"
    return main_clean


def enrich_word_entry(
    word: str,
    existing_primary: str,
    morph_gloss: str,
    mueller_body: str,
    ipa: str,
) -> str:
    # 1. Hand-curated editorial glosses first
    if word in CURATED_MULTI:
        main, alts = CURATED_MULTI[word]
        return compose_entry_value(main, list(alts), ipa)

    # 2. Seed from existing modern Google translation and/or irregular verb gloss
    seed_tokens: List[str] = []
    for raw_source in (existing_primary, morph_gloss):
        if not raw_source:
            continue
        # If existing value was already pipe-delimited from a previous run, unpack it
        if "|" in raw_source:
            parts = raw_source.split("|")
            raw_items = [parts[0]] + (parts[1].split(",") if len(parts) > 1 and parts[1] else [])
        else:
            raw_items = re.split(r"[;,]", raw_source)
        for item in raw_items:
            c = item.strip()
            if c and c.lower() not in [x.lower() for x in seed_tokens]:
                seed_tokens.append(c)

    primary = seed_tokens[0] if seed_tokens else ""
    alts = seed_tokens[1:]

    # 3. Extract multi-meaning senses from Mueller 7, anchored to our modern primary translation
    if mueller_body:
        homonyms = extract_mueller_homonyms(mueller_body)
        anchor_terms = [t.lower() for t in seed_tokens if t]

        def matches_anchor(gloss_list: List[str]) -> bool:
            for t in anchor_terms:
                stem = t[:5] if len(t) >= 4 else t
                for g in gloss_list[:8]:
                    if g == t or (len(stem) >= 4 and g.startswith(stem)):
                        return True
            return False

        scored_h = sorted(
            ((0 if any(matches_anchor(pos_sec) for pos_sec in h) else 1, hi, h) for hi, h in enumerate(homonyms)),
            key=lambda x: (x[0], x[1]),
        )

        ordered_glosses: List[str] = []
        has_matched_h = bool(scored_h and scored_h[0][0] == 0)
        for h_miss, _, h in scored_h:
            if has_matched_h and h_miss == 1 and len(ordered_glosses) >= 3:
                break
            scored_pos = sorted(
                enumerate(h),
                key=lambda pair: (0 if matches_anchor(pair[1]) else 1, pair[0]),
            )
            for p_rank, (_, sec) in enumerate(scored_pos):
                cap = 4 if p_rank == 0 else 2
                for g in sec[:cap]:
                    if g not in ordered_glosses:
                        ordered_glosses.append(g)

        if not primary and ordered_glosses:
            primary = ordered_glosses[0]
            ordered_glosses = ordered_glosses[1:]

        seen_stems = {primary[:6].lower().replace("ё", "е")} if primary else set()
        for a in alts:
            seen_stems.add(a[:6].lower().replace("ё", "е"))
        for g in ordered_glosses:
            if len(alts) >= 4:
                break
            g_norm = g.lower().replace("ё", "е")
            if g_norm == primary.lower().replace("ё", "е") or g_norm in [a.lower().replace("ё", "е") for a in alts]:
                continue
            if len(g_norm) >= 5 and g_norm[:6] in seen_stems:
                continue
            alts.append(g)
            seen_stems.add(g_norm[:6])

    if not primary:
        return ""
    return compose_entry_value(primary, alts, ipa)


async def build_dictionary(
    repo_root: pathlib.Path,
    out_path: pathlib.Path,
    target_count: int,
    concurrency: int,
) -> Dict[str, str]:
    t0 = time.time()
    cache_dir = get_source_cache_dir()

    # Load existing quick-dict.json as guaranteed modern primary anchor
    existing_anchors: Dict[str, str] = {}
    if out_path.exists():
        try:
            existing_anchors = json.loads(out_path.read_text(encoding="utf-8"))
            print(f"Loaded {len(existing_anchors)} existing primary anchors from {out_path.name}", flush=True)
        except Exception:
            existing_anchors = {}

    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        )
    }
    limits = httpx.Limits(max_connections=concurrency + 4, max_keepalive_connections=concurrency)

    async with httpx.AsyncClient(headers=headers, limits=limits, follow_redirects=True) as client:
        # 1. Fetch open-source dictionaries & frequency lists (cached locally in %LOCALAPPDATA%)
        m7_path, ipa_us_path, ipa_uk_path, (freq50k, google10k) = await asyncio.gather(
            ensure_cached_file(client, cache_dir / "mueller7.dict", MUELLER7_URL),
            ensure_cached_file(client, cache_dir / "en_US.txt", IPA_US_URL),
            ensure_cached_file(client, cache_dir / "en_UK.txt", IPA_UK_URL),
            fetch_word_lists(client, cache_dir),
        )

        print("Parsing Mueller 7 & IPA dictionaries...", flush=True)
        m7 = parse_mueller7_raw(m7_path)
        ipa_us = load_ipa_map(ipa_us_path)
        ipa_uk = load_ipa_map(ipa_uk_path)
        print(
            f"Loaded Mueller7={len(m7)} headwords, IPA_US={len(ipa_us)}, IPA_UK={len(ipa_uk)}",
            flush=True,
        )

        demo_words = extract_demo_book_words(repo_root)
        morph_words, morph_glosses = extract_morphology_words(repo_root)
        google_set = set(google10k)

        # Build prioritized vocabulary up to target_count (~12,000 words)
        ordered: List[str] = []
        seen: Set[str] = set()

        def add_all(items: List[str], cap: int = 0) -> None:
            for w in items:
                if cap and len(ordered) >= cap:
                    break
                if w not in seen and is_clean_word(w):
                    seen.add(w)
                    ordered.append(w)

        # Priority 1: Curated, demo books, irregular verbs, all existing anchors
        add_all(list(CURATED_MULTI.keys()))
        add_all(demo_words)
        add_all(morph_words)
        add_all(list(existing_anchors.keys()))

        # Priority 2: High-frequency prose words present in Mueller 7 (instant multi-meaning, zero extra API calls!)
        freq_in_m7 = [w for w in freq50k[:30000] if w in m7]
        add_all(freq_in_m7, cap=target_count)

        # Priority 3: Any remaining intersection of freq50k & google10k
        add_all([w for w in freq50k[:25000] if w in google_set], cap=target_count)

        print(f"Target vocabulary size: {len(ordered)} unique words", flush=True)

        # Translate ONLY words that have neither an existing anchor, nor Mueller 7 entry, nor curated/morph gloss
        need_translate = [
            w
            for w in ordered
            if w not in CURATED_MULTI
            and w not in existing_anchors
            and w not in m7
            and w not in morph_glosses
        ]
        translated_new: Dict[str, str] = {}
        if need_translate:
            batches = [need_translate[i : i + 40] for i in range(0, len(need_translate), 40)]
            sem = asyncio.Semaphore(concurrency)
            stats = {"requests": 0, "splits": 0}
            print(f"Translating {len(need_translate)} missing words in {len(batches)} batches...", flush=True)
            results = await asyncio.gather(*(translate_batch(client, sem, b, stats) for b in batches))
            for chunk in results:
                translated_new.update(chunk)

    # Compose final enriched pipe-delimited dictionary
    final_dict: Dict[str, str] = {}
    multi_count = 0
    ipa_count = 0

    for w in ordered:
        anchor = existing_anchors.get(w) or translated_new.get(w) or ""
        morph_ru = morph_glosses.get(w, "")
        m7_body = m7.get(w, "")
        ipa = ipa_us.get(w) or ipa_uk.get(w) or ""

        val = enrich_word_entry(w, anchor, morph_ru, m7_body, ipa)
        if not val:
            continue
        final_dict[w] = val
        parts = val.split("|")
        if len(parts) >= 2 and parts[1].strip():
            multi_count += 1
        if len(parts) >= 3 and parts[2].strip():
            ipa_count += 1

    sorted_dict = {k: final_dict[k] for k in sorted(final_dict.keys())}
    elapsed = time.time() - t0
    print(
        f"Built {len(sorted_dict)} entries in {elapsed:.1f}s — "
        f"multi-meaning: {multi_count} ({100 * multi_count / max(1, len(sorted_dict)):.1f}%), "
        f"with IPA: {ipa_count} ({100 * ipa_count / max(1, len(sorted_dict)):.1f}%)",
        flush=True,
    )
    return sorted_dict


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Folio offline quick EN->RU multi-meaning + IPA dictionary.")
    parser.add_argument("--target", type=int, default=12000, help="Target word count (default: 12000)")
    parser.add_argument("--concurrency", type=int, default=8, help="Concurrent fallback requests (default: 8)")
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

    quick_dict = asyncio.run(build_dictionary(repo_root, out_path, args.target, args.concurrency))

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

    print("\nSpot-check (35 everyday & literary words):")
    missing = []
    for w in SPOT_CHECK_WORDS:
        val = quick_dict.get(w)
        print(f"  {w:12s} -> {val or 'MISSING!'}")
        if not val:
            missing.append(w)

    if len(quick_dict) < 8000:
        print(f"ERROR: Dictionary too small ({len(quick_dict)} < 8000)", file=sys.stderr)
        return 1
    if missing:
        print(f"ERROR: Missing spot-check words: {missing}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

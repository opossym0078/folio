#!/usr/bin/env python3
"""
Folio — Offline Quick English-to-Russian Literary Multi-Meaning + IPA Dictionary Builder
Generates a compact, high-coverage (~25,000+ words) JSON dictionary at
web/data/quick-dict.json in pipe-delimited format:
    "main|alt1, alt2, alt3|/ipa/"
for 0ms instant multi-meaning translation + IPA in the reader.

Sources (all public / open-source):
  - Mueller 7th Edition EN->RU Dictionary (37,500+ lowercase English headwords)
  - open-dict-data/ipa-dict en_US.txt & en_UK.txt (125,000+ exact IPAs)
  - FrequencyWords en_50k + google-10000-english-no-swears
  - Local web/js/demo-books.js & web/js/morphology.js
  - Existing web/data/quick-dict.json (modern primary anchors)

Usage:
    python scripts/build_quick_dict.py [--target 26000] [--out web/data/quick-dict.json]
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
from typing import Dict, List, Optional, Set, Tuple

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
    "abs", "abu", "aaron", "sql", "api", "sdk", "rgb", "hsv", "wifi", "sms",
    "mms", "vpn", "dns", "ssh", "ftp", "tcp", "udp", "iso", "ascii", "utf",
}

# Editorial-grade curated multi-meaning glosses for high-frequency & polysemous literary words
CURATED_MULTI: Dict[str, Tuple[str, List[str]]] = {
    "a": ("неоп. артикль", ["один", "какой-то"]),
    "an": ("неоп. артикль", ["один (перед гласной)"]),
    "the": ("опред. артикль", ["этот", "тот самый"]),
    "he": ("он", []),
    "she": ("она", []),
    "it": ("оно", ["это", "он / она (неод.)"]),
    "we": ("мы", ["наш круг"]),
    "they": ("они", ["люди"]),
    "you": ("ты", ["вы", "тебе / вам"]),
    "probably": ("вероятно", ["возможно", "наверное"]),
    "discussing": ("обсуждая", ["обсуждение", "обсуждать", "дискутировать"]),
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
    "remembered": ("вспомнил", ["помнил", "запомнил"]),
    "remark": ("замечание", ["заметить", "отметить", "высказаться"]),
    "remarked": ("заметил", ["отметил", "высказался"]),
    "pennies": ("пенсы", ["пенни", "гроши", "мелкие монеты"]),
    "penny": ("пенни", ["цент", "грош", "мелкая монета"]),
    "parsimony": ("скупость", ["бережливость", "прижимистость"]),
    "mendicancy": ("нищенство", ["попрошайничество", "бедность"]),
    "gloom": ("мрак", ["уныние", "сумрак", "темнота"]),
    "darkness": ("темнота", ["тьма", "мрак", "сумерки"]),
    "frightened": ("испуганный", ["напуганный", "испугал"]),
    "heiress": ("наследница", ["правопреемница"]),
    "heiresses": ("наследницы", ["наследница"]),
    "mistress": ("хозяйка", ["госпожа", "возлюбленная", "наставница"]),
    "mistresses": ("хозяйки", ["госпожи", "возлюбленные"]),
    "goddess": ("богиня", ["божество"]),
    "goddesses": ("богини", ["богиня"]),
    "gentleman": ("джентльмен", ["господин", "благородный человек"]),
    "gentlemen": ("джентльмены", ["господа"]),
    "apologetically": ("виновато", ["извиняясь", "с извинением"]),
    "unaccountable": ("необъяснимый", ["странный", "непонятный"]),
    "whispering": ("шёпот", ["шепчущий", "шелест"]),
    "shudder": ("вздрогнуть", ["содрогаться", "дрожь"]),
    "mutter": ("бормотать", ["ворчать", "бормотание"]),
    "mumble": ("бормотать", ["мямлить", "невнятно говорить"]),
    "sinister": ("зловещий", ["мрачный", "дурной"]),
    "startle": ("вспугнуть", ["испугать", "поразить"]),
    "bewilder": ("сбивать с толку", ["озадачивать", "смущать"]),
    "quiver": ("дрожать", ["трепетать", "дрожь", "колчан"]),
    "glimpse": ("мелькание", ["быстрый взгляд", "увидеть мельком"]),
    "scowl": ("хмуриться", ["хмурый взгляд", "смотреть исподлобья"]),
    "sigh": ("вздох", ["вздыхать", "тосковать"]),
    "frown": ("хмуриться", ["нахмуриться", "хмурый взгляд"]),
    "shrug": ("пожать плечами", ["пожимание плечами"]),
    "dread": ("страх", ["ужас", "страшиться", "опасаться"]),
    "haunt": ("преследовать", ["не давать покоя", "часто посещать"]),
    "dull": ("тусклый", ["скучный", "тупой", "пасмурный"]),
    "frightful": ("ужасный", ["страшный", "жуткий"]),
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
    "heiresses", "heiress", "mistresses", "goddesses", "gentlemen",
    "apologetically", "frightened", "darkness", "gloom", "remarked",
    "stood", "friend", "unaccountable", "whispering", "remembered",
    "borders", "hours", "discussing", "shudder", "sinister",
    "bewilder", "quiver", "glimpse", "pale", "window",
]

CYRILLIC_RE = re.compile(r"[а-яА-ЯёЁ]")
ALPHA_WORD_RE = re.compile(r"^[a-z]{2,20}$")
CYR_CLEAN_RE = re.compile(r"^[а-яё][а-яё\s\-]{1,26}$")

# Strict domain filter (used first to prioritize everyday general-language meanings)
SKIP_DOMAIN_STRICT_RE = re.compile(
    r"_(?:уст|ист|геральд|шотл|диал|библ|арх|редк|вульг|жарг|груз|миф|рел|церк|астр|бот|зоол|геол|хим|анат|горн|полигр|текст|охот|карт|шахм|муз|театр|ав|мор|воен|тех|мат|физ|эл|мед|юр|фин|ком|эк|биол|лингв|грам|с\.-х|ж\.-д|спорт|кин|кино|фото|радио|стр|типогр|метал|политич|дип|парл|сл|детск)\."
)

# Relaxed domain filter (fallback ONLY if strict pass produced 0 glosses — rescues e.g. algebra, orchid, sonata, anchor)
SKIP_DOMAIN_RELAXED_RE = re.compile(
    r"_(?:уст|ист|геральд|шотл|диал|арх|редк|вульг|жарг|груз|сл)\."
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
    "пр", "др", "т", "д", "п", "см", "ср", "е", "н", "тж", "уст", "разг",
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
    s = raw.split(",")[0].strip()
    s = s.replace("ɫ", "l").replace("ɹ", "r").replace("ɡ", "g").replace("ɚ", "ər")
    if not s.startswith("/"):
        s = "/" + s.strip("[]/") + "/"
    inner = s[1:-1]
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
# Mueller 7th Edition Parser (lowercase headwords vs capitalized proper nouns)
# ---------------------------------------------------------------------------

def parse_mueller7_raw(path: pathlib.Path) -> Tuple[Dict[str, str], Set[str]]:
    """Returns (lowercase_headwords_dict, proper_noun_only_set)."""
    text = path.read_text(encoding="utf-8", errors="replace")
    lower_entries: Dict[str, str] = {}
    upper_only: Set[str] = set()
    cur_raw_head: Optional[str] = None
    cur_lines: List[str] = []

    def commit():
        if cur_raw_head is None:
            return
        body = "\n".join(cur_lines)
        if ALPHA_WORD_RE.match(cur_raw_head):
            lower_entries[cur_raw_head] = body
        elif re.match(r"^[A-Z][a-z]{1,19}$", cur_raw_head):
            upper_only.add(cur_raw_head.lower())

    for line in text.splitlines():
        if line and not line[0].isspace():
            commit()
            cur_raw_head = line.strip()
            cur_lines = []
        elif cur_raw_head is not None:
            cur_lines.append(line)
    commit()

    proper_only = upper_only - set(lower_entries.keys())
    return lower_entries, proper_only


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


def parse_clean_glosses_from_chunk(chunk: str, domain_re: re.Pattern) -> List[str]:
    s = chunk.strip()
    if not s:
        return []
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

    masked = re.sub(r"_[A-Za-zа-яА-ЯёЁ\.\-]+", lambda m: "§§" + m.group(0)[1:] + "§§", s)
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

    if domain_re.match(re.sub(r"^_[a-z]+\.\s*", "", s)):
        return []

    s = re.sub(r"\([^)]*\)", " ", s)

    pieces = re.split(r"[;,]", s)
    out: List[str] = []
    for p in pieces:
        p = p.strip()
        if not p or domain_re.search(p):
            continue
        p = re.sub(r"_[A-Za-zа-яА-ЯёЁ\.\-]+", " ", p)
        # Strip ALL Mueller abbreviations (и пр., и др., и т. д., и т. п., см., уст., разг., etc.)
        p = re.sub(
            r"\b(?:и\s+пр|и\s+др|и\s+т\.?\s*д|и\s+т\.?\s*п|т\.?\s*е|т\.?\s*н|т\.?\s*к|гл\.?\s*обр|тж|обыкн|см|ср|уст|разг|перен|поэт|книжн|пренебр|шутл|ирон|груб|вульг|жарг|напр|букв|прибл|особ|пр|др|кем-л|чем-л|кого-л|чего-л|кому-л|чему-л|ком-л|чём-л|кого|чего)\b\.?",
            " ",
            p,
            flags=re.I,
        )
        p = re.sub(r"[«»\"'!?:\[\](){}<>=]", " ", p)
        p = re.sub(r"\s+", " ", p).strip(" .-,;:")
        # Strip stray trailing "и" / "и пр" after abbreviation removal
        p = re.sub(r"\s+(?:и|или|пр|др)$", "", p).strip(" .-,;:")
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


def extract_mueller_homonyms(body: str, relaxed: bool = False) -> List[List[List[str]]]:
    domain_re = SKIP_DOMAIN_RELAXED_RE if relaxed else SKIP_DOMAIN_STRICT_RE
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
        for g in parse_clean_glosses_from_chunk(line, domain_re):
            if g not in current_pos:
                current_pos.append(g)
    if current_pos:
        homonyms[-1].append(current_pos)
    res = [h for h in homonyms if h]
    total_glosses = sum(len(sec) for h in res for sec in h)
    if total_glosses < 2 and not relaxed:
        relaxed_res = extract_mueller_homonyms(body, relaxed=True)
        if sum(len(sec) for h in relaxed_res for sec in h) > total_glosses:
            return relaxed_res
    return res


def extract_morphology_words(repo_root: pathlib.Path) -> Tuple[List[str], Dict[str, str], Dict[str, str]]:
    """Returns (all_forms, base_ru_glosses, inflected_form_to_base_map)."""
    morph_path = repo_root / "web" / "js" / "morphology.js"
    words: List[str] = []
    glosses: Dict[str, str] = {}
    form_to_base: Dict[str, str] = {}
    if not morph_path.exists():
        return words, glosses, form_to_base

    src = morph_path.read_text(encoding="utf-8")
    m = re.search(r"const RAW_IRREGULAR_VERBS = \[(.*?)\];", src, re.S)
    if not m:
        return words, glosses, form_to_base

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
                        if v != base and v not in form_to_base:
                            form_to_base[v] = base
    return words, glosses, form_to_base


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


def find_lemma_in_m7(word: str, m7_lower: Dict[str, str], irreg_map: Dict[str, str]) -> Optional[str]:
    """Find base lemma in lowercase Mueller 7 for an inflected English word (e.g. remembered -> remember)."""
    if word in m7_lower:
        return word
    if word in irreg_map and irreg_map[word] in m7_lower:
        return irreg_map[word]

    candidates: List[str] = []
    if word.endswith("ied") and len(word) >= 5:
        candidates.append(word[:-3] + "y")
    if word.endswith("ed") and len(word) >= 4:
        stem = word[:-2]
        candidates.extend([stem, stem + "e"])
        if len(stem) >= 3 and stem[-1] == stem[-2]:
            candidates.append(stem[:-1])
    if word.endswith("ing") and len(word) >= 5:
        stem = word[:-3]
        candidates.extend([stem, stem + "e"])
        if len(stem) >= 3 and stem[-1] == stem[-2]:
            candidates.append(stem[:-1])
        if word.endswith("ying"):
            candidates.append(word[:-4] + "ie")
    if word.endswith("ies") and len(word) >= 4:
        candidates.extend([word[:-3] + "y", word[:-1]])
    if word.endswith("es") and len(word) >= 4:
        candidates.extend([word[:-2], word[:-1]])
    if word.endswith("s") and len(word) >= 4 and not re.search(r"(ous|ness|less|ss|is|us|ics)$", word):
        candidates.append(word[:-1])
    if word.endswith("ier") and len(word) >= 5:
        candidates.append(word[:-3] + "y")
    if word.endswith("iest") and len(word) >= 6:
        candidates.append(word[:-4] + "y")
    if word.endswith("er") and len(word) >= 4:
        stem = word[:-2]
        candidates.extend([stem, stem + "e"])
        if len(stem) >= 3 and stem[-1] == stem[-2]:
            candidates.append(stem[:-1])
    if word.endswith("est") and len(word) >= 5:
        stem = word[:-3]
        candidates.extend([stem, stem + "e"])
        if len(stem) >= 3 and stem[-1] == stem[-2]:
            candidates.append(stem[:-1])
    if word.endswith("ly") and len(word) >= 5:
        stem = word[:-2]
        candidates.append(stem)
        if stem.endswith("i"):
            candidates.append(stem[:-1] + "y")

    for cand in candidates:
        if cand in m7_lower:
            return cand
    return None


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


def compose_entry_value(main: str, alts: List[str], ipa: str) -> str:
    """Compact pipe-delimited value: 'main|alt1, alt2, alt3|/ipa/' (always fits 1st alt cleanly!)."""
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
        # Always allow at least 1 crisp alt up to 74 chars total, then keep 2nd/3rd compact <= 60 chars
        max_budget = 74 if len(kept_alts) == 0 else 60
        if total_len + len(a_clean) + 2 > max_budget:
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


def extract_mueller_ranked_glosses(mueller_body: str, anchor_terms: List[str]) -> List[str]:
    if not mueller_body:
        return []
    homonyms = extract_mueller_homonyms(mueller_body)
    if not homonyms:
        return []

    def matches_anchor(gloss_list: List[str]) -> bool:
        for t in anchor_terms:
            stem = t[:5] if len(t) >= 4 else t
            for g in gloss_list[:8]:
                g_norm = g.replace("ё", "е")
                t_norm = t.replace("ё", "е")
                s_norm = stem.replace("ё", "е")
                if g_norm == t_norm or (len(s_norm) >= 4 and g_norm.startswith(s_norm)):
                    return True
        return False

    scored_h = sorted(
        ((0 if any(matches_anchor(pos_sec) for pos_sec in h) else 1, hi, h) for hi, h in enumerate(homonyms)),
        key=lambda x: (x[0], x[1]),
    )

    ordered_glosses: List[str] = []
    has_matched_h = bool(anchor_terms and scored_h and scored_h[0][0] == 0)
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
    return ordered_glosses


def enrich_word_entry(
    word: str,
    existing_primary: str,
    morph_gloss: str,
    mueller_body: str,
    lemma_mueller_body: str,
    ipa: str,
) -> str:
    # 1. Hand-curated editorial glosses first
    if word in CURATED_MULTI:
        main, alts = CURATED_MULTI[word]
        return compose_entry_value(main, list(alts), ipa)

    # Strip any stale Mueller abbreviations from existing anchors too
    def strip_anchor_abbrevs(s: str) -> str:
        s = re.sub(
            r"\b(?:и\s+пр|и\s+др|и\s+т\.?\s*д|и\s+т\.?\s*п|см|ср|уст|разг|перен)\b\.?",
            "",
            s,
            flags=re.I,
        )
        return re.sub(r"\s+", " ", s).strip(" .-,;:")

    # 2. Seed from existing modern Google translation and/or irregular verb gloss
    seed_tokens: List[str] = []
    for raw_source in (existing_primary, morph_gloss):
        if not raw_source:
            continue
        if "|" in raw_source:
            parts = raw_source.split("|")
            raw_items = [parts[0]] + (parts[1].split(",") if len(parts) > 1 and parts[1] else [])
        else:
            raw_items = re.split(r"[;,]", raw_source)
        for item in raw_items:
            c = strip_anchor_abbrevs(item.strip())
            if c and c.lower().replace("ё", "е") not in [x.lower().replace("ё", "е") for x in seed_tokens]:
                seed_tokens.append(c)

    primary = seed_tokens[0] if seed_tokens else ""
    alts = seed_tokens[1:]
    anchor_terms = [t.lower() for t in seed_tokens if t]

    # 3. Extract multi-meaning senses from own Mueller 7 entry, or base lemma's Mueller 7 entry for inflections!
    source_body = mueller_body or lemma_mueller_body
    if source_body:
        ordered_glosses = extract_mueller_ranked_glosses(source_body, anchor_terms)
        if not primary and ordered_glosses:
            primary = ordered_glosses[0]
            ordered_glosses = ordered_glosses[1:]

        seen_stems = {primary[:8].lower().replace("ё", "е")} if primary else set()
        for a in alts:
            seen_stems.add(a[:8].lower().replace("ё", "е"))
        for g in ordered_glosses:
            if len(alts) >= 4:
                break
            g_norm = g.lower().replace("ё", "е")
            if g_norm == primary.lower().replace("ё", "е") or g_norm in [a.lower().replace("ё", "е") for a in alts]:
                continue
            if len(g_norm) >= 8 and g_norm[:8] in seen_stems:
                continue
            alts.append(g)
            seen_stems.add(g_norm[:8])

    if not primary:
        return ""
    return compose_entry_value(primary, alts, ipa)


async def build_dictionary(
    repo_root: pathlib.Path,
    out_path: pathlib.Path,
    target_count: int,
) -> Dict[str, str]:
    t0 = time.time()
    cache_dir = get_source_cache_dir()

    # Load existing quick-dict.json as modern primary anchors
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

    async with httpx.AsyncClient(headers=headers, follow_redirects=True) as client:
        m7_path, ipa_us_path, ipa_uk_path, (freq50k, google10k) = await asyncio.gather(
            ensure_cached_file(client, cache_dir / "mueller7.dict", MUELLER7_URL),
            ensure_cached_file(client, cache_dir / "en_US.txt", IPA_US_URL),
            ensure_cached_file(client, cache_dir / "en_UK.txt", IPA_UK_URL),
            fetch_word_lists(client, cache_dir),
        )

    print("Parsing Mueller 7 (lowercase vs proper nouns) & IPA dictionaries...", flush=True)
    m7_lower, m7_proper_only = parse_mueller7_raw(m7_path)
    ipa_us = load_ipa_map(ipa_us_path)
    ipa_uk = load_ipa_map(ipa_uk_path)
    print(
        f"Loaded Mueller7_lower={len(m7_lower)}, proper_only={len(m7_proper_only)}, "
        f"IPA_US={len(ipa_us)}, IPA_UK={len(ipa_uk)}",
        flush=True,
    )

    demo_words = extract_demo_book_words(repo_root)
    morph_words, morph_glosses, irreg_map = extract_morphology_words(repo_root)
    freq_rank = {w: idx for idx, w in enumerate(freq50k)}
    google_set = set(google10k)

    # Pre-extract glosses for lowercase Mueller 7 headwords so we can prioritize multi-meaning literary words
    ordered: List[str] = []
    seen: Set[str] = set()

    def add_word(w: str, allow_proper: bool = False) -> bool:
        if w in seen or not is_clean_word(w):
            return False
        if not allow_proper and w in m7_proper_only:
            return False
        seen.add(w)
        ordered.append(w)
        return True

    # Priority 1: Guaranteed core — curated glosses, demo books, irregular verbs
    for w in CURATED_MULTI.keys():
        add_word(w, allow_proper=True)
    for w in demo_words:
        add_word(w, allow_proper=True)
    for w in morph_words:
        add_word(w, allow_proper=True)

    # Priority 2: ALL en_50k words present in lowercase Mueller 7 (17,370+ everyday & literary words!)
    for w in freq50k:
        if w in m7_lower:
            add_word(w)

    # Priority 3: Clean high-frequency inflected anchors (top 15k freq) whose lemma is in m7_lower
    # (Idempotent across rebuilds & excludes proper nouns/IT junk!)
    for w in sorted(existing_anchors.keys(), key=lambda x: freq_rank.get(x, 999999)):
        if w in seen or w in m7_proper_only or not is_clean_word(w):
            continue
        if w in m7_lower:
            continue
        if freq_rank.get(w, 999999) < 15000 and find_lemma_in_m7(w, m7_lower, irreg_map):
            add_word(w)

    # Priority 4: Remaining lowercase Mueller 7 headwords — prioritize entries with IPA, then remaining clean literary words!
    extra_m7 = [w for w in m7_lower.keys() if w not in seen and is_clean_word(w)]
    extra_m7.sort(
        key=lambda w: (
            0 if (w in ipa_us or w in ipa_uk) else 1,
            0 if w in google_set else 1,
            0 if (w in ipa_us and w in ipa_uk) else 1,
            0 if 4 <= len(w) <= 13 else 1,
            w,
        )
    )

    print(f"Core candidate words before literary expansion: {len(ordered)} (target={target_count})", flush=True)

    final_dict: Dict[str, str] = {}
    multi_count = 0
    ipa_count = 0
    dropped_empty = 0

    def resolve_ipa_for_word(w: str, m7_body: str, base_lemma: Optional[str]) -> str:
        ipa = ipa_us.get(w) or ipa_uk.get(w) or ""
        if ipa:
            return ipa
        # Extract Mueller [IPA] transcription if present
        if m7_body:
            m_tr = re.search(r"\[([^\]]{2,32})\]", m7_body[:140])
            if m_tr:
                raw_m = m_tr.group(1).replace("↗", "ˈ").replace("↘", "ˌ").replace("ɜ", "ə").strip()
                if raw_m and not re.search(r"[а-яА-ЯёЁ\s,;]", raw_m):
                    return clean_ipa(raw_m)
        # Derive phonological IPA from base lemma if inflected
        if base_lemma:
            base_ipa = ipa_us.get(base_lemma) or ipa_uk.get(base_lemma) or ""
            if base_ipa:
                core = base_ipa.strip("/")
                if w.endswith("s") and (not base_lemma.endswith("s") or w == base_lemma + "es"):
                    if re.search(r"(?:tʃ|dʒ|[szʃʒ])$", core):
                        return f"/{core}ɪz/"
                    if re.search(r"[ptkfθ]$", core):
                        return f"/{core}s/"
                    return f"/{core}z/"
                if w.endswith("ed") and not base_lemma.endswith("ed"):
                    if re.search(r"[td]$", core):
                        return f"/{core}ɪd/"
                    if re.search(r"(?:tʃ|[pkfθsʃ])$", core):
                        return f"/{core}t/"
                    return f"/{core}d/"
                if w.endswith("ing") and not base_lemma.endswith("ing"):
                    return f"/{core}ɪŋ/"
                if w.endswith("ly") and not base_lemma.endswith("ly"):
                    return f"/{core}i/" if core.endswith("l") else f"/{core}li/"
                return base_ipa
        return ""

    for w in ordered:
        anchor = existing_anchors.get(w, "")
        morph_ru = morph_glosses.get(w, "")
        m7_body = m7_lower.get(w, "")
        base_lemma = None if m7_body else find_lemma_in_m7(w, m7_lower, irreg_map)
        lemma_body = m7_lower.get(base_lemma, "") if base_lemma else ""

        ipa = resolve_ipa_for_word(w, m7_body, base_lemma)
        val = enrich_word_entry(w, anchor, morph_ru, m7_body, lemma_body, ipa)
        if not val:
            dropped_empty += 1
            continue
        final_dict[w] = val
        parts = val.split("|")
        if len(parts) >= 2 and parts[1].strip():
            multi_count += 1
        if len(parts) >= 3 and parts[2].strip():
            ipa_count += 1

    # Fill remaining slots up to target_count strictly with rich multi-meaning literary Mueller 7 words!
    for w in extra_m7:
        if len(final_dict) >= target_count:
            break
        if w in final_dict:
            continue
        m7_body = m7_lower.get(w, "")
        ipa = resolve_ipa_for_word(w, m7_body, None)
        val = enrich_word_entry(w, "", "", m7_body, "", ipa)
        if not val:
            continue
        parts = val.split("|")
        if len(parts) >= 2 and parts[1].strip():
            final_dict[w] = val
            multi_count += 1
            if len(parts) >= 3 and parts[2].strip():
                ipa_count += 1

    sorted_dict = {k: final_dict[k] for k in sorted(final_dict.keys())}
    elapsed = time.time() - t0
    print(
        f"Built {len(sorted_dict)} entries in {elapsed:.1f}s (dropped_empty={dropped_empty}) — "
        f"multi-meaning: {multi_count} ({100 * multi_count / max(1, len(sorted_dict)):.1f}%), "
        f"with IPA: {ipa_count} ({100 * ipa_count / max(1, len(sorted_dict)):.1f}%)",
        flush=True,
    )
    return sorted_dict


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Folio offline quick EN->RU literary multi-meaning + IPA dictionary.")
    parser.add_argument("--target", type=int, default=32000, help="Target word count (default: 32000)")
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

    quick_dict = asyncio.run(build_dictionary(repo_root, out_path, args.target))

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

    print("\nSpot-check (30 literary & everyday words):")
    missing = []
    for w in SPOT_CHECK_WORDS:
        val = quick_dict.get(w)
        print(f"  {w:12s} -> {val or 'MISSING!'}")
        if not val:
            missing.append(w)

    if len(quick_dict) < 22000:
        print(f"ERROR: Dictionary too small ({len(quick_dict)} < 22000)", file=sys.stderr)
        return 1
    if missing:
        print(f"ERROR: Missing spot-check words: {missing}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

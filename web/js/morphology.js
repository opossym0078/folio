/**
 * Folio — English Morphology, Irregular Verbs, Conjugation, 12+4 Tenses & Phrasal Verbs
 * Pure zero-dependency ES module for browser runtime.
 */

// ---------------------------------------------------------------------------
// 1. Irregular Verbs Database (220+ English irregular verbs)
// Tuple format: [base, past, participle, ruGloss, optionalGerund, optionalThirdPerson]
// ---------------------------------------------------------------------------
const RAW_IRREGULAR_VERBS = [
  ['abide', 'abode / abided', 'abode / abided', 'пребывать, терпеть'],
  ['arise', 'arose', 'arisen', 'возникать, подниматься'],
  ['awake', 'awoke', 'awoken / awaked', 'просыпаться, будить'],
  ['be', 'was / were', 'been', 'быть, являться', 'being', 'is'],
  ['bear', 'bore', 'borne / born', 'нести, выносить, рождать'],
  ['beat', 'beat', 'beaten', 'бить, побеждать'],
  ['become', 'became', 'become', 'становиться'],
  ['befall', 'befell', 'befallen', 'случаться, постигать'],
  ['beget', 'begot', 'begotten', 'порождать'],
  ['begin', 'began', 'begun', 'начинать'],
  ['behold', 'beheld', 'beheld', 'созерцать, видеть'],
  ['bend', 'bent', 'bent', 'гнуть, сгибаться'],
  ['bereave', 'bereft / bereaved', 'bereft / bereaved', 'лишать'],
  ['beseech', 'besought / beseeched', 'besought / beseeched', 'умолять'],
  ['beset', 'beset', 'beset', 'осаждать, окружать'],
  ['bet', 'bet / betted', 'bet / betted', 'держать пари'],
  ['bid', 'bid / bade', 'bid / bidden', 'предлагать цену, велеть'],
  ['bind', 'bound', 'bound', 'связывать'],
  ['bite', 'bit', 'bitten', 'кусать'],
  ['bleed', 'bled', 'bled', 'кровоточить'],
  ['blow', 'blew', 'blown', 'дуть'],
  ['break', 'broke', 'broken', 'ломать, разбивать'],
  ['breed', 'bred', 'bred', 'разводить, выводить'],
  ['bring', 'brought', 'brought', 'приносить'],
  ['broadcast', 'broadcast', 'broadcast', 'транслировать'],
  ['build', 'built', 'built', 'строить'],
  ['burn', 'burned / burnt', 'burned / burnt', 'гореть, жечь'],
  ['burst', 'burst', 'burst', 'лопаться, взрываться'],
  ['buy', 'bought', 'bought', 'покупать'],
  ['can', 'could', 'been able to', 'мочь, уметь', '', 'can'],
  ['cast', 'cast', 'cast', 'бросать, отливать'],
  ['catch', 'caught', 'caught', 'ловить, поймать'],
  ['chide', 'chid / chided', 'chidden / chided', 'упрекать, журить'],
  ['choose', 'chose', 'chosen', 'выбирать'],
  ['cleave', 'clove / cleft', 'cloven / cleft', 'раскалывать, прилипать'],
  ['cling', 'clung', 'clung', 'цепляться, прижиматься'],
  ['clothe', 'clothed / clad', 'clothed / clad', 'одевать'],
  ['come', 'came', 'come', 'приходить'],
  ['cost', 'cost', 'cost', 'стоить'],
  ['creep', 'crept', 'crept', 'ползти, красться'],
  ['cut', 'cut', 'cut', 'резать'],
  ['deal', 'dealt', 'dealt', 'иметь дело, раздавать'],
  ['dig', 'dug', 'dug', 'копать'],
  ['dive', 'dived / dove', 'dived', 'нырять'],
  ['do', 'did', 'done', 'делать', 'doing', 'does'],
  ['draw', 'drew', 'drawn', 'рисовать, тянуть'],
  ['dream', 'dreamed / dreamt', 'dreamed / dreamt', 'мечтать, видеть сны'],
  ['drink', 'drank', 'drunk', 'пить'],
  ['drive', 'drove', 'driven', 'водить, гнать'],
  ['dwell', 'dwelt / dwelled', 'dwelt / dwelled', 'обитать, жить'],
  ['eat', 'ate', 'eaten', 'есть, кушать'],
  ['fall', 'fell', 'fallen', 'падать'],
  ['feed', 'fed', 'fed', 'кормить'],
  ['feel', 'felt', 'felt', 'чувствовать'],
  ['fight', 'fought', 'fought', 'бороться, драться'],
  ['find', 'found', 'found', 'находить'],
  ['fit', 'fit / fitted', 'fit / fitted', 'подходить, соответствовать'],
  ['flee', 'fled', 'fled', 'бежать, спасаться бегством', 'fleeing'],
  ['fling', 'flung', 'flung', 'швырять, бросать'],
  ['fly', 'flew', 'flown', 'летать'],
  ['forbear', 'forbore', 'forborne', 'воздерживаться'],
  ['forbid', 'forbade / forbad', 'forbidden', 'запрещать'],
  ['forecast', 'forecast / forecasted', 'forecast / forecasted', 'прогнозировать'],
  ['forego', 'forewent', 'foregone', 'отказываться, предшествовать', 'foregoing', 'foregoes'],
  ['foresee', 'foresaw', 'foreseen', 'предвидеть', 'foreseeing'],
  ['foretell', 'foretold', 'foretold', 'предсказывать'],
  ['forget', 'forgot', 'forgotten', 'забывать'],
  ['forgive', 'forgave', 'forgiven', 'прощать'],
  ['forsake', 'forsook', 'forsaken', 'покидать, оставлять'],
  ['freeze', 'froze', 'frozen', 'замерзать, замораживать'],
  ['get', 'got', 'got / gotten', 'получать, становиться'],
  ['gild', 'gilded / gilt', 'gilded / gilt', 'золотить'],
  ['gird', 'girded / girt', 'girded / girt', 'опоясывать'],
  ['give', 'gave', 'given', 'давать'],
  ['go', 'went', 'gone', 'идти, ехать', 'going', 'goes'],
  ['grind', 'ground', 'ground', 'молоть, точить'],
  ['grow', 'grew', 'grown', 'расти, выращивать'],
  ['hang', 'hung / hanged', 'hung / hanged', 'висеть, вешать'],
  ['have', 'had', 'had', 'иметь', 'having', 'has'],
  ['hear', 'heard', 'heard', 'слышать'],
  ['heave', 'heaved / hove', 'heaved / hove', 'поднимать, вздыматься'],
  ['hew', 'hewed', 'hewn / hewed', 'рубить, тесать'],
  ['hide', 'hid', 'hidden / hid', 'прятать, скрываться'],
  ['hit', 'hit', 'hit', 'ударять, попадать'],
  ['hold', 'held', 'held', 'держать'],
  ['hurt', 'hurt', 'hurt', 'ранить, причинять боль'],
  ['inlay', 'inlaid', 'inlaid', 'инкрустировать'],
  ['input', 'input / inputted', 'input / inputted', 'вводить данные'],
  ['inset', 'inset', 'inset', 'вставлять'],
  ['interweave', 'interwove', 'interwoven', 'переплетать'],
  ['keep', 'kept', 'kept', 'хранить, держать'],
  ['kneel', 'knelt / kneeled', 'knelt / kneeled', 'становиться на колени'],
  ['knit', 'knit / knitted', 'knit / knitted', 'вязать'],
  ['know', 'knew', 'known', 'знать'],
  ['lade', 'laded', 'laden / laded', 'нагружать'],
  ['lay', 'laid', 'laid', 'класть, положить'],
  ['lead', 'led', 'led', 'вести, руководить'],
  ['lean', 'leaned / leant', 'leaned / leant', 'наклоняться, опираться'],
  ['leap', 'leaped / leapt', 'leaped / leapt', 'прыгать'],
  ['learn', 'learned / learnt', 'learned / learnt', 'учить, узнавать'],
  ['leave', 'left', 'left', 'оставлять, уходить'],
  ['lend', 'lent', 'lent', 'одалживать'],
  ['let', 'let', 'let', 'позволять, пускать'],
  ['lie', 'lay', 'lain', 'лежать', 'lying'],
  ['light', 'lit / lighted', 'lit / lighted', 'зажигать, освещать'],
  ['lose', 'lost', 'lost', 'терять, проигрывать'],
  ['make', 'made', 'made', 'делать, создавать'],
  ['may', 'might', 'might', 'мочь (разрешение/вероятность)', '', 'may'],
  ['mean', 'meant', 'meant', 'означать, иметь в виду'],
  ['meet', 'met', 'met', 'встречать, знакомиться'],
  ['mislay', 'mislaid', 'mislaid', 'задевать, потерять'],
  ['mislead', 'misled', 'misled', 'вводить в заблуждение'],
  ['misread', 'misread', 'misread', 'неверно истолковать'],
  ['misspell', 'misspelled / misspelt', 'misspelled / misspelt', 'писать с ошибкой'],
  ['misspend', 'misspent', 'misspent', 'растрачивать зря'],
  ['mistake', 'mistook', 'mistaken', 'ошибаться, путать'],
  ['misunderstand', 'misunderstood', 'misunderstood', 'неправильно понять'],
  ['mow', 'mowed', 'mown / mowed', 'косить'],
  ['must', 'had to', 'had to', 'быть должным', '', 'must'],
  ['offset', 'offset', 'offset', 'компенсировать, уравновешивать'],
  ['outbid', 'outbid', 'outbid', 'перебивать цену'],
  ['outdo', 'outdid', 'outdone', 'превосходить', 'outdoing', 'outdoes'],
  ['outgrow', 'outgrew', 'outgrown', 'перерастать'],
  ['outrun', 'outran', 'outrun', 'обгонять'],
  ['outsell', 'outsold', 'outsold', 'продаваться лучше'],
  ['outshine', 'outshone', 'outshone', 'затмевать'],
  ['overcome', 'overcame', 'overcome', 'преодолевать'],
  ['overdo', 'overdid', 'overdone', 'переусердствовать', 'overdoing', 'overdoes'],
  ['overdraw', 'overdrew', 'overdrawn', 'превышать кредит'],
  ['overeat', 'overate', 'overeaten', 'переедать'],
  ['overfly', 'overflew', 'overflown', 'перелетать'],
  ['overhang', 'overhung', 'overhung', 'нависать'],
  ['overhear', 'overheard', 'overheard', 'подслушать, случайно услышать'],
  ['overlay', 'overlaid', 'overlaid', 'покрывать, накладывать'],
  ['overpay', 'overpaid', 'overpaid', 'переплачивать'],
  ['override', 'overrode', 'overridden', 'переопределять, отменять'],
  ['overrun', 'overran', 'overrun', 'наводнять, превышать'],
  ['oversee', 'oversaw', 'overseen', 'наблюдать, контролировать', 'overseeing'],
  ['oversleep', 'overslept', 'overslept', 'проспать'],
  ['overtake', 'overtook', 'overtaken', 'догонять, обгонять'],
  ['overthrow', 'overthrew', 'overthrown', 'свергать'],
  ['partake', 'partook', 'partaken', 'принимать участие, вкушать'],
  ['pay', 'paid', 'paid', 'платить'],
  ['plead', 'pleaded / pled', 'pleaded / pled', 'умолять, защищаться в суде'],
  ['preset', 'preset', 'preset', 'задавать заранее'],
  ['proofread', 'proofread', 'proofread', 'вычитывать корректуру'],
  ['prove', 'proved', 'proven / proved', 'доказывать'],
  ['put', 'put', 'put', 'класть, ставить'],
  ['quit', 'quit / quitted', 'quit / quitted', 'бросать, прекращать'],
  ['read', 'read', 'read', 'читать'],
  ['rebuild', 'rebuilt', 'rebuilt', 'перестраивать'],
  ['recast', 'recast', 'recast', 'переделывать, менять состав'],
  ['redo', 'redid', 'redone', 'переделывать', 'redoing', 'redoes'],
  ['rehear', 'reheard', 'reheard', 'переслушивать'],
  ['remake', 'remade', 'remade', 'переделывать'],
  ['rend', 'rent', 'rent', 'раздирать, рвать'],
  ['repay', 'repaid', 'repaid', 'возвращать долг, отплачивать'],
  ['reread', 'reread', 'reread', 'перечитывать'],
  ['rerun', 'reran', 'rerun', 'повторно запускать'],
  ['resell', 'resold', 'resold', 'перепродавать'],
  ['resend', 'resent', 'resent', 'отправлять повторно'],
  ['reset', 'reset', 'reset', 'сбрасывать'],
  ['resit', 'resat', 'resat', 'пересдавать экзамен'],
  ['retake', 'retook', 'retaken', 'переснимать, пересдавать'],
  ['retell', 'retold', 'retold', 'пересказывать'],
  ['rethink', 'rethought', 'rethought', 'переосмысливать'],
  ['rewind', 'rewound', 'rewound', 'перематывать'],
  ['rewrite', 'rewrote', 'rewritten', 'переписывать'],
  ['rid', 'rid / ridded', 'rid / ridded', 'избавлять'],
  ['ride', 'rode', 'ridden', 'ехать верхом, кататься'],
  ['ring', 'rang', 'rung', 'звонить, звенеть'],
  ['rise', 'rose', 'risen', 'подниматься, вставать'],
  ['run', 'ran', 'run', 'бежать, управлять'],
  ['saw', 'sawed', 'sawn / sawed', 'пилить'],
  ['say', 'said', 'said', 'говорить, сказать'],
  ['see', 'saw', 'seen', 'видеть', 'seeing'],
  ['seek', 'sought', 'sought', 'искать, стремиться'],
  ['sell', 'sold', 'sold', 'продавать'],
  ['send', 'sent', 'sent', 'отправлять, посылать'],
  ['set', 'set', 'set', 'устанавливать, ставить'],
  ['sew', 'sewed', 'sewn / sewed', 'шить'],
  ['shake', 'shook', 'shaken', 'трясти'],
  ['shall', 'should', 'should', 'долженствовать (будущее)', '', 'shall'],
  ['shave', 'shaved', 'shaved / shaven', 'брить, бриться'],
  ['shear', 'sheared', 'shorn / sheared', 'стричь (шерсть)'],
  ['shed', 'shed', 'shed', 'проливать, сбрасывать'],
  ['shine', 'shone / shined', 'shone / shined', 'сиять, светить'],
  ['shoe', 'shod / shoed', 'shod / shoed', 'подковывать', 'shoeing'],
  ['shoot', 'shot', 'shot', 'стрелять, снимать'],
  ['show', 'showed', 'shown / showed', 'показывать'],
  ['shrink', 'shrank / shrunk', 'shrunk / shrunken', 'сжиматься, садиться'],
  ['shut', 'shut', 'shut', 'закрывать'],
  ['sing', 'sang', 'sung', 'петь'],
  ['sink', 'sank', 'sunk / sunken', 'тонуть, опускаться'],
  ['sit', 'sat', 'sat', 'сидеть'],
  ['slay', 'slew', 'slain', 'убивать, сражать'],
  ['sleep', 'slept', 'slept', 'спать'],
  ['slide', 'slid', 'slid', 'скользить'],
  ['sling', 'slung', 'slung', 'швырять, вешать через плечо'],
  ['slink', 'slunk', 'slunk', 'красться'],
  ['slit', 'slit', 'slit', 'разрезать, прорезать'],
  ['smell', 'smelled / smelt', 'smelled / smelt', 'пахнуть, нюхать'],
  ['smite', 'smote', 'smitten', 'поражать, ударять'],
  ['sneak', 'sneaked / snuck', 'sneaked / snuck', 'прокрадываться'],
  ['sow', 'sowed', 'sown / sowed', 'сеять'],
  ['speak', 'spoke', 'spoken', 'говорить, разговаривать'],
  ['speed', 'sped / speeded', 'sped / speeded', 'мчаться, ускорять'],
  ['spell', 'spelled / spelt', 'spelled / spelt', 'произносить по буквам'],
  ['spend', 'spent', 'spent', 'тратить, проводить время'],
  ['spill', 'spilled / spilt', 'spilled / spilt', 'проливать'],
  ['spin', 'spun', 'spun', 'крутить, прясть'],
  ['spit', 'spat / spit', 'spat / spit', 'плевать'],
  ['split', 'split', 'split', 'раскалывать, делить'],
  ['spoil', 'spoiled / spoilt', 'spoiled / spoilt', 'портить, баловать'],
  ['spread', 'spread', 'spread', 'распространять, намазывать'],
  ['spring', 'sprang / sprung', 'sprung', 'прыгать, возникать'],
  ['stand', 'stood', 'stood', 'стоять, терпеть'],
  ['steal', 'stole', 'stolen', 'красть'],
  ['stick', 'stuck', 'stuck', 'приклеивать, застревать'],
  ['sting', 'stung', 'stung', 'жалить'],
  ['stink', 'stank / stunk', 'stunk', 'вонять'],
  ['strew', 'strewed', 'strewn / strewed', 'усыпать, разбрасывать'],
  ['stride', 'strode', 'stridden', 'шагать'],
  ['strike', 'struck', 'struck / stricken', 'ударять, поражать'],
  ['string', 'strung', 'strung', 'нанизывать, натягивать'],
  ['strive', 'strove / strived', 'striven / strived', 'стремиться, стараться'],
  ['sublet', 'sublet', 'sublet', 'сдавать в субаренду'],
  ['swear', 'swore', 'sworn', 'клясться, ругаться'],
  ['sweep', 'swept', 'swept', 'подметать, проноситься'],
  ['swell', 'swelled', 'swollen / swelled', 'набухать, пухнуть'],
  ['swim', 'swam', 'swum', 'плавать'],
  ['swing', 'swung', 'swung', 'качаться, размахивать'],
  ['take', 'took', 'taken', 'брать, принимать'],
  ['teach', 'taught', 'taught', 'учить, обучать'],
  ['tear', 'tore', 'torn', 'рвать, разрывать'],
  ['tell', 'told', 'told', 'рассказывать, говорить'],
  ['think', 'thought', 'thought', 'думать'],
  ['thrive', 'throve / thrived', 'thriven / thrived', 'процветать'],
  ['throw', 'threw', 'thrown', 'бросать, кидать'],
  ['thrust', 'thrust', 'thrust', 'толкать, вонзать'],
  ['tread', 'trod', 'trodden / trod', 'ступать, топтать'],
  ['typeset', 'typeset', 'typeset', 'набирать текст'],
  ['unbend', 'unbent', 'unbent', 'разгибать'],
  ['unbind', 'unbound', 'unbound', 'развязывать'],
  ['underbid', 'underbid', 'underbid', 'сбивать цену'],
  ['undercut', 'undercut', 'undercut', 'подрезать, сбивать цену'],
  ['undergo', 'underwent', 'undergone', 'подвергаться, переносить', 'undergoing', 'undergoes'],
  ['underlie', 'underlay', 'underlain', 'лежать в основе', 'underlying'],
  ['underpay', 'underpaid', 'underpaid', 'недоплачивать'],
  ['undersell', 'undersold', 'undersold', 'продавать дешевле'],
  ['understand', 'understood', 'understood', 'понимать'],
  ['undertake', 'undertook', 'undertaken', 'предпринимать'],
  ['underwrite', 'underwrote', 'underwritten', 'подписываться, страховать'],
  ['undo', 'undid', 'undone', 'отменять, расстёгивать', 'undoing', 'undoes'],
  ['unfreeze', 'unfroze', 'unfrozen', 'размораживать'],
  ['unlearn', 'unlearned / unlearnt', 'unlearned / unlearnt', 'разучиться'],
  ['unmake', 'unmade', 'unmade', 'разрушать, отменять'],
  ['unsay', 'unsaid', 'unsaid', 'брать слова обратно'],
  ['unwind', 'unwound', 'unwound', 'разматывать, расслабляться'],
  ['uphold', 'upheld', 'upheld', 'поддерживать, отстаивать'],
  ['upset', 'upset', 'upset', 'расстраивать, опрокидывать'],
  ['wake', 'woke / waked', 'woken / waked', 'просыпаться, будить'],
  ['waylay', 'waylaid', 'waylaid', 'подстерегать'],
  ['wear', 'wore', 'worn', 'носить (одежду), изнашиваться'],
  ['weave', 'wove / weaved', 'woven / weaved', 'ткать, плести'],
  ['wed', 'wed / wedded', 'wed / wedded', 'вступать в брак'],
  ['weep', 'wept', 'wept', 'плакать, рыдать'],
  ['wet', 'wet / wetted', 'wet / wetted', 'мочить, смачивать'],
  ['will', 'would', 'would', 'хотеть, вспомог. глагол будущего', '', 'will'],
  ['win', 'won', 'won', 'побеждать, выигрывать'],
  ['wind', 'wound', 'wound', 'заводить, виться, обматывать'],
  ['withdraw', 'withdrew', 'withdrawn', 'отзывать, снимать, отступать'],
  ['withhold', 'withheld', 'withheld', 'удерживать, отказывать'],
  ['withstand', 'withstood', 'withstood', 'выдерживать, противостоять'],
  ['wring', 'wrung', 'wrung', 'выжимать, скручивать'],
  ['write', 'wrote', 'written', 'писать'],
];

const MODAL_VERBS = new Set(['can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must', 'ought']);

const INTRANSITIVE_VERBS = new Set([
  'be', 'go', 'come', 'arrive', 'sleep', 'die', 'happen', 'exist', 'live',
  'sit', 'stand', 'wait', 'walk', 'smile', 'laugh', 'cry', 'weep', 'stay',
  'fall', 'rise', 'arise', 'seem', 'appear', 'belong', 'remain', 'lie',
  'kneel', 'creep', 'slink', 'stride', 'thrive', 'dwell', 'flee', 'swim',
  'shine', 'bleed', 'stink', 'occur', 'vanish', 'disappear', 'emerge',
]);

// Verbs that double final consonant before -ing / -ed
const DOUBLING_VERBS = new Set([
  'run', 'stop', 'sit', 'get', 'put', 'cut', 'plan', 'drop', 'shop', 'swim',
  'begin', 'forget', 'prefer', 'refer', 'occur', 'recur', 'confer', 'defer',
  'infer', 'transfer', 'deter', 'admit', 'commit', 'emit', 'omit', 'permit',
  'submit', 'transmit', 'remit', 'regret', 'upset', 'reset', 'forbid', 'equip',
  'control', 'patrol', 'compel', 'repel', 'expel', 'propel', 'excel', 'rebel',
  'hug', 'beg', 'dig', 'nod', 'clap', 'wrap', 'slip', 'trip', 'grip', 'skip',
  'step', 'ship', 'rub', 'sob', 'grab', 'stab', 'drag', 'brag', 'shrug', 'chat',
  'pat', 'fit', 'hit', 'knit', 'quit', 'split', 'spot', 'plot', 'rot', 'trot',
  'stir', 'blur', 'scar', 'star', 'bar', 'jar', 'war', 'hum', 'strum', 'drum',
  'slam', 'jam', 'cram', 'trim', 'skim', 'brim', 'dim', 'stem', 'spin', 'win',
  'grin', 'thin', 'sin', 'pin', 'ban', 'scan', 'span', 'tan', 'fan', 'man',
  'can', 'stun', 'shun', 'bet', 'let', 'set', 'wet', 'pet', 'fret', 'net',
  'vet', 'pop', 'hop', 'mop', 'chop', 'crop', 'flop', 'top', 'tap', 'nap',
  'map', 'snap', 'flap', 'slap', 'trap', 'zap', 'dip', 'nip', 'rip', 'sip',
  'tip', 'zip', 'whip', 'chip', 'clip', 'flip', 'strip', 'swap', 'bud', 'thud',
  'shed', 'shred', 'wed', 'rob', 'bob', 'lob', 'mob', 'jog', 'log', 'clog',
  'flog', 'plug', 'slug', 'tug', 'mug', 'rug', 'lug', 'chug', 'bag', 'gag',
  'lag', 'nag', 'rag', 'sag', 'tag', 'wag', 'flag', 'snag', 'stag', 'bat',
  'cat', 'fat', 'hat', 'mat', 'rat', 'sat', 'vat', 'flat', 'spat', 'splat',
  'squat', 'bit', 'grit', 'pit', 'slit', 'spit', 'wit', 'dot', 'got', 'jot',
  'knot', 'lot', 'not', 'pot', 'shot', 'slot', 'tot', 'blot', 'clot', 'gut',
  'hut', 'jut', 'nut', 'rut', 'shut', 'strut', 'abut', 'allot', 'annul',
  'appal', 'babysit', 'befit', 'beget', 'combat', 'cup', 'dab', 'dam', 'dip',
  'dub', 'fib', 'fob', 'forbid', 'format', 'fulfil', 'gab', 'hem', 'jab',
  'kidnap', 'lap', 'lip', 'lop', 'mar', 'nab', 'nip', 'offset', 'outbid',
  'outrun', 'outwit', 'overlap', 'overrun', 'pad', 'peg', 'pen', 'pod',
  'preset', 'prod', 'program', 'prop', 'pun', 'quip', 'ram', 'rap', 'refit',
  'rerun', 'resit', 'rid', 'rig', 'rim', 'sap', 'scam', 'scrub', 'scud',
  'shag', 'sham', 'shin', 'skid', 'skim', 'skin', 'slop', 'slur', 'smut',
  'snub', 'spud', 'spur', 'squib', 'stab', 'strop', 'stub', 'stud', 'sub',
  'sublet', 'sum', 'sun', 'sup', 'swab', 'swig', 'swot', 'tab', 'tar', 'tin',
  'tug', 'typeset', 'unplug', 'unwrap', 'unzip', 'wad', 'web', 'whir', 'whiz',
  'wig', 'yap', 'yip', 'zag', 'zig',
]);

// Regular spelling helper functions
function isVowel(ch) {
  return ch === 'a' || ch === 'e' || ch === 'i' || ch === 'o' || ch === 'u';
}

function isConsonant(ch) {
  return /^[a-z]$/.test(ch) && !isVowel(ch);
}

function shouldDoubleFinalConsonant(base) {
  if (DOUBLING_VERBS.has(base)) return true;
  if (base.length < 3 || base.length > 5) return false;
  const last = base[base.length - 1];
  const prev = base[base.length - 2];
  const prev2 = base[base.length - 3];
  if (last === 'w' || last === 'x' || last === 'y' || last === 'h' || last === 'r') return false;
  if (!isConsonant(last) || !isVowel(prev) || !isConsonant(prev2)) return false;
  // Exclude common 2-syllable unstressed-end verbs
  if (/(en|el|er|et|it|on|or|op)$/.test(base) && base.length >= 5) return false;
  // Count vowel groups (approx syllables)
  const groups = base.match(/[aeiouy]+/g);
  return Boolean(groups && groups.length === 1);
}

function computeThirdPerson(base) {
  if (base === 'be') return 'is';
  if (base === 'have') return 'has';
  if (base === 'do') return 'does';
  if (base === 'go') return 'goes';
  if (MODAL_VERBS.has(base)) return base;
  if (/(s|ss|sh|ch|x|z)$/.test(base)) return base + 'es';
  if (base.endsWith('o') && base.length >= 2 && isConsonant(base[base.length - 2])) {
    return base + 'es';
  }
  if (base.endsWith('y') && base.length >= 2 && isConsonant(base[base.length - 2])) {
    return base.slice(0, -1) + 'ies';
  }
  return base + 's';
}

function computeGerund(base) {
  if (base === 'be') return 'being';
  if (MODAL_VERBS.has(base)) return '';
  if (base.endsWith('ie')) return base.slice(0, -2) + 'ying';
  if (/(ee|ye|oe)$/.test(base)) return base + 'ing';
  if (base.endsWith('e') && base.length > 2) return base.slice(0, -1) + 'ing';
  if (base.endsWith('c')) return base + 'king';
  if (shouldDoubleFinalConsonant(base)) return base + base[base.length - 1] + 'ing';
  return base + 'ing';
}

function computeRegularPast(base) {
  if (base.endsWith('e')) return base + 'd';
  if (base.endsWith('y') && base.length >= 2 && isConsonant(base[base.length - 2])) {
    return base.slice(0, -1) + 'ied';
  }
  if (base.endsWith('c')) return base + 'ked';
  if (shouldDoubleFinalConsonant(base)) return base + base[base.length - 1] + 'ed';
  return base + 'ed';
}

// Hydrate Irregular Verb Map & Reverse Indices
export const IRREGULAR_VERBS = Object.create(null);
const IRREGULAR_PAST_INDEX = new Map();       // v2 -> entry[]
const IRREGULAR_PARTICIPLE_INDEX = new Map(); // v3 -> entry[]
const IRREGULAR_ING_INDEX = new Map();        // v-ing -> entry
const IRREGULAR_3RD_INDEX = new Map();        // 3rd -> entry

function splitVariants(str) {
  return String(str || '')
    .split('/')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s && !s.includes(' '));
}

for (const tuple of RAW_IRREGULAR_VERBS) {
  const [base, past, participle, ru, customGerund, customThird] = tuple;
  const entry = {
    base,
    past,
    participle,
    gerund: customGerund !== undefined ? customGerund : computeGerund(base),
    thirdPerson: customThird !== undefined ? customThird : computeThirdPerson(base),
    ru: ru || '',
  };
  IRREGULAR_VERBS[base] = entry;

  for (const v2 of splitVariants(past)) {
    if (v2 === base) continue;
    if (!IRREGULAR_PAST_INDEX.has(v2)) IRREGULAR_PAST_INDEX.set(v2, []);
    IRREGULAR_PAST_INDEX.get(v2).push(entry);
  }
  for (const v3 of splitVariants(participle)) {
    if (v3 === base) continue;
    if (!IRREGULAR_PARTICIPLE_INDEX.has(v3)) IRREGULAR_PARTICIPLE_INDEX.set(v3, []);
    IRREGULAR_PARTICIPLE_INDEX.get(v3).push(entry);
  }
  if (entry.gerund && entry.gerund !== base) {
    IRREGULAR_ING_INDEX.set(entry.gerund, entry);
  }
  if (entry.thirdPerson && entry.thirdPerson !== base) {
    IRREGULAR_3RD_INDEX.set(entry.thirdPerson, entry);
  }
}

// ---------------------------------------------------------------------------
// 2. Contractions, Special Forms, Irregular Plurals & Irregular Adjectives
// ---------------------------------------------------------------------------
const CONTRACTIONS = {
  "don't": { lemma: 'do', note: 'сокращение от do not', pos: 'verb' },
  "doesn't": { lemma: 'do', note: 'сокращение от does not', pos: 'verb' },
  "didn't": { lemma: 'do', note: 'сокращение от did not', pos: 'verb' },
  "won't": { lemma: 'will', note: 'сокращение от will not', pos: 'verb' },
  "wouldn't": { lemma: 'will', note: 'сокращение от would not', pos: 'verb' },
  "can't": { lemma: 'can', note: 'сокращение от cannot', pos: 'verb' },
  "cannot": { lemma: 'can', note: 'отрицательная форма can not', pos: 'verb' },
  "couldn't": { lemma: 'can', note: 'сокращение от could not', pos: 'verb' },
  "shan't": { lemma: 'shall', note: 'сокращение от shall not', pos: 'verb' },
  "shouldn't": { lemma: 'shall', note: 'сокращение от should not', pos: 'verb' },
  "isn't": { lemma: 'be', note: 'сокращение от is not', pos: 'verb' },
  "aren't": { lemma: 'be', note: 'сокращение от are not', pos: 'verb' },
  "wasn't": { lemma: 'be', note: 'сокращение от was not', pos: 'verb' },
  "weren't": { lemma: 'be', note: 'сокращение от were not', pos: 'verb' },
  "ain't": { lemma: 'be', note: 'разг. сокращение от am/is/are/have not', pos: 'verb' },
  "haven't": { lemma: 'have', note: 'сокращение от have not', pos: 'verb' },
  "hasn't": { lemma: 'have', note: 'сокращение от has not', pos: 'verb' },
  "hadn't": { lemma: 'have', note: 'сокращение от had not', pos: 'verb' },
  "mustn't": { lemma: 'must', note: 'сокращение от must not', pos: 'verb' },
  "needn't": { lemma: 'need', note: 'сокращение от need not', pos: 'verb' },
  "mightn't": { lemma: 'may', note: 'сокращение от might not', pos: 'verb' },
  "daren't": { lemma: 'dare', note: 'сокращение от dare not', pos: 'verb' },
  "oughtn't": { lemma: 'ought', note: 'сокращение от ought not', pos: 'verb' },
  "i'm": { lemma: 'be', note: 'сокращение от I am', pos: 'verb' },
  "you're": { lemma: 'be', note: 'сокращение от you are', pos: 'verb' },
  "we're": { lemma: 'be', note: 'сокращение от we are', pos: 'verb' },
  "they're": { lemma: 'be', note: 'сокращение от they are', pos: 'verb' },
  "he's": { lemma: 'be', note: 'сокращение от he is / he has', pos: 'verb' },
  "she's": { lemma: 'be', note: 'сокращение от she is / she has', pos: 'verb' },
  "it's": { lemma: 'be', note: 'сокращение от it is / it has', pos: 'verb' },
  "that's": { lemma: 'that', note: 'сокращение от that is / that has', pos: 'pronoun' },
  "there's": { lemma: 'there', note: 'сокращение от there is / there has', pos: 'adverb' },
  "here's": { lemma: 'here', note: 'сокращение от here is', pos: 'adverb' },
  "what's": { lemma: 'what', note: 'сокращение от what is / what has', pos: 'pronoun' },
  "who's": { lemma: 'who', note: 'сокращение от who is / who has', pos: 'pronoun' },
  "where's": { lemma: 'where', note: 'сокращение от where is', pos: 'adverb' },
  "when's": { lemma: 'when', note: 'сокращение от when is', pos: 'adverb' },
  "why's": { lemma: 'why', note: 'сокращение от why is', pos: 'adverb' },
  "how's": { lemma: 'how', note: 'сокращение от how is', pos: 'adverb' },
  "let's": { lemma: 'let', note: 'сокращение от let us (давай / давайте)', pos: 'verb' },
  "i've": { lemma: 'have', note: 'сокращение от I have', pos: 'verb' },
  "you've": { lemma: 'have', note: 'сокращение от you have', pos: 'verb' },
  "we've": { lemma: 'have', note: 'сокращение от we have', pos: 'verb' },
  "they've": { lemma: 'have', note: 'сокращение от they have', pos: 'verb' },
  "would've": { lemma: 'have', note: 'сокращение от would have', pos: 'verb' },
  "could've": { lemma: 'have', note: 'сокращение от could have', pos: 'verb' },
  "should've": { lemma: 'have', note: 'сокращение от should have', pos: 'verb' },
  "might've": { lemma: 'have', note: 'сокращение от might have', pos: 'verb' },
  "must've": { lemma: 'have', note: 'сокращение от must have', pos: 'verb' },
  "i'll": { lemma: 'will', note: 'сокращение от I will', pos: 'verb' },
  "you'll": { lemma: 'will', note: 'сокращение от you will', pos: 'verb' },
  "he'll": { lemma: 'will', note: 'сокращение от he will', pos: 'verb' },
  "she'll": { lemma: 'will', note: 'сокращение от she will', pos: 'verb' },
  "it'll": { lemma: 'will', note: 'сокращение от it will', pos: 'verb' },
  "we'll": { lemma: 'will', note: 'сокращение от we will', pos: 'verb' },
  "they'll": { lemma: 'will', note: 'сокращение от they will', pos: 'verb' },
  "that'll": { lemma: 'will', note: 'сокращение от that will', pos: 'verb' },
  "there'll": { lemma: 'will', note: 'сокращение от there will', pos: 'verb' },
  "who'll": { lemma: 'will', note: 'сокращение от who will', pos: 'verb' },
  "i'd": { lemma: 'would', note: 'сокращение от I would / I had', pos: 'verb' },
  "you'd": { lemma: 'would', note: 'сокращение от you would / you had', pos: 'verb' },
  "he'd": { lemma: 'would', note: 'сокращение от he would / he had', pos: 'verb' },
  "she'd": { lemma: 'would', note: 'сокращение от she would / she had', pos: 'verb' },
  "it'd": { lemma: 'would', note: 'сокращение от it would / it had', pos: 'verb' },
  "we'd": { lemma: 'would', note: 'сокращение от we would / we had', pos: 'verb' },
  "they'd": { lemma: 'would', note: 'сокращение от they would / they had', pos: 'verb' },
  "that'd": { lemma: 'would', note: 'сокращение от that would / that had', pos: 'verb' },
  "who'd": { lemma: 'would', note: 'сокращение от who would / who had', pos: 'verb' },
  "y'all": { lemma: 'you', note: 'разг. сокращение от you all', pos: 'pronoun' },
  "ma'am": { lemma: 'madam', note: 'сокращение от madam', pos: 'noun' },
  "o'clock": { lemma: "o'clock", note: 'сокращение от of the clock (час/часов)', pos: 'adverb' },
  "tis": { lemma: 'be', note: 'поэтич. сокращение от it is', pos: 'verb' },
  "twas": { lemma: 'be', note: 'поэтич. сокращение от it was', pos: 'verb' },
  "ne'er": { lemma: 'never', note: 'поэтич. сокращение от never', pos: 'adverb' },
  "e'er": { lemma: 'ever', note: 'поэтич. сокращение от ever', pos: 'adverb' },
  "o'er": { lemma: 'over', note: 'поэтич. сокращение от over', pos: 'preposition' },
  "gonna": { lemma: 'go', note: 'разг. сокращение от going to', pos: 'verb' },
  "wanna": { lemma: 'want', note: 'разг. сокращение от want to', pos: 'verb' },
  "gotta": { lemma: 'get', note: 'разг. сокращение от got to / have got to', pos: 'verb' },
};

const SPECIAL_VERB_FORMS = {
  am: { lemma: 'be', note: 'форма глагола be (наст. время, 1-е л. ед. ч.)' },
  is: { lemma: 'be', note: 'форма глагола be (наст. время, 3-е л. ед. ч.)' },
  are: { lemma: 'be', note: 'форма глагола be (наст. время, мн. ч. / you)' },
  was: { lemma: 'be', note: 'Past Simple (V2) от глагола be (ед. ч.)' },
  were: { lemma: 'be', note: 'Past Simple (V2) от глагола be (мн. ч. / you)' },
  been: { lemma: 'be', note: 'Past Participle (V3) от глагола be' },
  being: { lemma: 'be', note: 'герундий / причастие (V-ing) от глагола be' },
  has: { lemma: 'have', note: '3-е лицо ед. ч. наст. времени от глагола have' },
  had: { lemma: 'have', note: 'Past Simple / Past Participle (V2/V3) от глагола have' },
  having: { lemma: 'have', note: 'герундий / причастие (V-ing) от глагола have' },
  does: { lemma: 'do', note: '3-е лицо ед. ч. наст. времени от глагола do' },
  did: { lemma: 'do', note: 'Past Simple (V2) от глагола do' },
  done: { lemma: 'do', note: 'Past Participle (V3) от глагола do' },
  doing: { lemma: 'do', note: 'герундий / причастие (V-ing) от глагола do' },
  goes: { lemma: 'go', note: '3-е лицо ед. ч. наст. времени от глагола go' },
  went: { lemma: 'go', note: 'Past Simple (V2) от глагола go' },
  gone: { lemma: 'go', note: 'Past Participle (V3) от глагола go' },
  going: { lemma: 'go', note: 'герундий / причастие (V-ing) от глагола go' },
  could: { lemma: 'can', note: 'прошедшая / вежливая форма модального глагола can' },
  would: { lemma: 'will', note: 'прошедшая / сослагательная форма от will' },
  should: { lemma: 'shall', note: 'модальный глагол (совет, долженствование; форма от shall)' },
  might: { lemma: 'may', note: 'форма от may (вероятность); также сущ. «мощь»' },
};

// Homographs that are common standalone nouns/adjectives in addition to being V2/V3
const HOMOGRAPH_NOUN_FIRST = {
  rose: { lemma: 'rose', altVerb: 'rise', note: 'также Past Simple (V2) от глагола rise', pos: 'noun' },
  ground: { lemma: 'ground', altVerb: 'grind', note: 'также V2/V3 от глагола grind', pos: 'noun' },
  wound: { lemma: 'wound', altVerb: 'wind', note: 'также V2/V3 от глагола wind', pos: 'noun' },
  bound: { lemma: 'bound', altVerb: 'bind', note: 'также V2/V3 от глагола bind', pos: 'adjective' },
  rent: { lemma: 'rent', altVerb: 'rend', note: 'также V2/V3 от глагола rend', pos: 'noun' },
  bit: { lemma: 'bit', altVerb: 'bite', note: 'также Past Simple (V2) от глагола bite', pos: 'noun' },
};

const HOMOGRAPH_VERB_NOTE = {
  left: 'Past Simple / Past Participle (V2/V3) от глагола leave (также прил. «левый»)',
  saw: 'Past Simple (V2) от глагола see (также сущ. «пила»)',
  thought: 'Past Simple / Past Participle (V2/V3) от глагола think (также сущ. «мысль»)',
  felt: 'Past Simple / Past Participle (V2/V3) от глагола feel (также сущ. «войлок»)',
  found: 'Past Simple / Past Participle (V2/V3) от глагола find (также гл. «основывать»)',
  lay: 'Past Simple (V2) от глагола lie «лежать» (также гл. lay «класть»)',
  shot: 'Past Simple / Past Participle (V2/V3) от глагола shoot (также сущ. «выстрел»)',
  bore: 'Past Simple (V2) от глагола bear (также гл. «наскучить»)',
  born: 'Past Participle (V3) от глагола bear («рождённый»)',
};

// Irregular plurals (singular -> plural and plural -> singular)
const IRREGULAR_PLURALS_PAIRS = [
  ['child', 'children'],
  ['man', 'men'],
  ['woman', 'women'],
  ['person', 'people'],
  ['tooth', 'teeth'],
  ['foot', 'feet'],
  ['goose', 'geese'],
  ['mouse', 'mice'],
  ['louse', 'lice'],
  ['ox', 'oxen'],
  ['knife', 'knives'],
  ['wife', 'wives'],
  ['life', 'lives'],
  ['leaf', 'leaves'],
  ['wolf', 'wolves'],
  ['thief', 'thieves'],
  ['half', 'halves'],
  ['calf', 'calves'],
  ['loaf', 'loaves'],
  ['shelf', 'shelves'],
  ['elf', 'elves'],
  ['self', 'selves'],
  ['sheaf', 'sheaves'],
  ['scarf', 'scarves'],
  ['hoof', 'hooves'],
  ['dwarf', 'dwarves'],
  ['wharf', 'wharves'],
  ['phenomenon', 'phenomena'],
  ['criterion', 'criteria'],
  ['automaton', 'automata'],
  ['analysis', 'analyses'],
  ['basis', 'bases'],
  ['crisis', 'crises'],
  ['diagnosis', 'diagnoses'],
  ['hypothesis', 'hypotheses'],
  ['oasis', 'oases'],
  ['parenthesis', 'parentheses'],
  ['synopsis', 'synopses'],
  ['thesis', 'theses'],
  ['axis', 'axes'],
  ['cactus', 'cacti'],
  ['fungus', 'fungi'],
  ['nucleus', 'nuclei'],
  ['radius', 'radii'],
  ['stimulus', 'stimuli'],
  ['syllabus', 'syllabi'],
  ['alumnus', 'alumni'],
  ['focus', 'foci'],
  ['datum', 'data'],
  ['medium', 'media'],
  ['bacterium', 'bacteria'],
  ['curriculum', 'curricula'],
  ['memorandum', 'memoranda'],
  ['millennium', 'millennia'],
  ['stratum', 'strata'],
  ['appendix', 'appendices'],
  ['index', 'indices'],
  ['matrix', 'matrices'],
  ['vertex', 'vertices'],
  ['formula', 'formulae'],
  ['antenna', 'antennae'],
  ['larva', 'larvae'],
  ['vertebra', 'vertebrae'],
  ['die', 'dice'],
  ['penny', 'pence'],
  ['gentleman', 'gentlemen'],
  ['policeman', 'policemen'],
  ['fireman', 'firemen'],
  ['businessman', 'businessmen'],
  ['spokesman', 'spokesmen'],
  ['workman', 'workmen'],
  ['fisherman', 'fishermen'],
  ['chairman', 'chairmen'],
  ['nobleman', 'noblemen'],
  ['watchman', 'watchmen'],
  ['englishman', 'englishmen'],
  ['frenchman', 'frenchmen'],
  ['postman', 'postmen'],
  ['statesman', 'statesmen'],
  ['salesman', 'salesmen'],
  ['craftsman', 'craftsmen'],
  ['horseman', 'horsemen'],
  ['snowman', 'snowmen'],
  ['gentlewoman', 'gentlewomen'],
  ['policewoman', 'policewomen'],
  ['businesswoman', 'businesswomen'],
  ['grandchild', 'grandchildren'],
  ['schoolchild', 'schoolchildren'],
  ['stepchild', 'stepchildren'],
  ['brother', 'brethren'],
];

const SINGULAR_TO_IRREG_PLURAL = new Map();
const IRREG_PLURAL_TO_SINGULAR = new Map();
for (const [sing, plur] of IRREGULAR_PLURALS_PAIRS) {
  if (!SINGULAR_TO_IRREG_PLURAL.has(sing)) SINGULAR_TO_IRREG_PLURAL.set(sing, plur);
  IRREG_PLURAL_TO_SINGULAR.set(plur, sing);
}
// Keep brother -> brothers as standard plural, only reverse-map brethren -> brother
SINGULAR_TO_IRREG_PLURAL.delete('brother');

const INVARIANT_PLURAL_NOUNS = new Set([
  'sheep', 'deer', 'fish', 'species', 'series', 'aircraft', 'spacecraft',
  'moose', 'salmon', 'trout', 'swine', 'offspring', 'bison', 'buffalo',
  'corps', 'means', 'crossroads', 'headquarters', 'news', 'scissors',
  'trousers', 'jeans', 'shorts', 'glasses', 'clothes', 'goods',
]);

const NOUNS_OES_PLURAL = new Set([
  'hero', 'potato', 'tomato', 'echo', 'torpedo', 'veto', 'embargo',
  'mosquito', 'volcano', 'tornado', 'domino', 'cargo', 'mango', 'motto',
]);

const IRREGULAR_COMPARATIVES = {
  better: { lemma: 'good', degree: 'сравнительная степень от good / well' },
  best: { lemma: 'good', degree: 'превосходная степень от good / well' },
  worse: { lemma: 'bad', degree: 'сравнительная степень от bad / ill' },
  worst: { lemma: 'bad', degree: 'превосходная степень от bad / ill' },
  farther: { lemma: 'far', degree: 'сравнительная степень от far (дальше)' },
  farthest: { lemma: 'far', degree: 'превосходная степень от far (дальше всего)' },
  further: { lemma: 'far', degree: 'сравнительная степень от far (дальнейший / далее)' },
  furthest: { lemma: 'far', degree: 'превосходная степень от far (самый дальний)' },
  less: { lemma: 'little', degree: 'сравнительная степень от little (меньше)' },
  lesser: { lemma: 'little', degree: 'сравнительная степень от little (меньший)' },
  least: { lemma: 'little', degree: 'превосходная степень от little (наименьший)' },
  more: { lemma: 'much', degree: 'сравнительная степень от much / many (больше)' },
  most: { lemma: 'much', degree: 'превосходная степень от much / many (больше всего)' },
  elder: { lemma: 'old', degree: 'сравнительная степень от old (старший в семье)' },
  eldest: { lemma: 'old', degree: 'превосходная степень от old (самый старший в семье)' },
};

const IRREGULAR_ADJ_TABLE = {
  good: { comparative: 'better', superlative: 'best' },
  well: { comparative: 'better', superlative: 'best' },
  bad: { comparative: 'worse', superlative: 'worst' },
  ill: { comparative: 'worse', superlative: 'worst' },
  far: { comparative: 'farther / further', superlative: 'farthest / furthest' },
  little: { comparative: 'less', superlative: 'least' },
  much: { comparative: 'more', superlative: 'most' },
  many: { comparative: 'more', superlative: 'most' },
  old: { comparative: 'older / elder', superlative: 'oldest / eldest' },
};

// Protected base words that MUST NOT be mangled by regular suffix stripping
const PROTECTED_BASE_WORDS = new Set([
  // -ed false positives
  'bed', 'red', 'fed', 'led', 'wed', 'shed', 'sled', 'fled', 'bred', 'bled', 'sped', 'shred',
  'need', 'seed', 'feed', 'weed', 'deed', 'reed', 'heed', 'bleed', 'breed', 'creed', 'greed',
  'speed', 'steed', 'tweed', 'indeed', 'exceed', 'proceed', 'succeed', 'hundred', 'sacred',
  'wicked', 'naked', 'hatred', 'kindred', 'ragged', 'rugged', 'crooked', 'wretched', 'beloved',
  'biped', 'moped', 'coed', 'forehead', 'watershed', 'bloodshed', 'bedspread',
  // -ing false positives
  'king', 'ring', 'thing', 'sing', 'bring', 'spring', 'string', 'swing', 'wing', 'cling',
  'fling', 'sling', 'sting', 'wring', 'ping', 'zing', 'ding', 'during', 'morning', 'evening',
  'something', 'nothing', 'everything', 'anything', 'ceiling', 'darling', 'sibling', 'sterling',
  'shilling', 'pudding', 'wedding', 'lightning', 'offspring', 'plaything', 'duckling', 'gosling',
  'sapling', 'seedling', 'fledgling', 'earthling', 'starling', 'herring', 'earring', 'shoestring',
  'hamstring', 'heartstring', 'viking', 'awning', 'building', 'meaning', 'feeling', 'meeting',
  'painting', 'clothing', 'blessing', 'morning', 'evening', 'cunning', 'willing', 'unwilling',
  'pending', 'outgoing', 'ongoing', 'upcoming', 'outstanding', 'charming', 'stunning', 'boring',
  'interesting', 'amazing', 'exciting', 'surprising', 'frightening',
  // -s / -es false positives
  'business', 'glass', 'grass', 'class', 'pass', 'mass', 'brass', 'bass', 'lass', 'less', 'mess',
  'bless', 'dress', 'press', 'stress', 'guess', 'chess', 'confess', 'express', 'impress', 'possess',
  'progress', 'process', 'access', 'success', 'excess', 'recess', 'address', 'actress', 'waitress',
  'hostess', 'mistress', 'princess', 'duchess', 'countess', 'goddess', 'lioness', 'empress',
  'heiress', 'mattress', 'fortress', 'distress', 'harness', 'witness', 'series', 'species',
  'always', 'perhaps', 'across', 'loss', 'boss', 'toss', 'moss', 'cross', 'floss', 'gloss',
  'gross', 'kiss', 'miss', 'bliss', 'hiss', 'abyss', 'dismiss', 'amiss', 'swiss', 'this', 'his',
  'is', 'was', 'as', 'has', 'us', 'thus', 'plus', 'bus', 'gas', 'yes', 'lens', 'news', 'means',
  'sometimes', 'besides', 'towards', 'nowadays', 'upstairs', 'downstairs', 'indoors', 'outdoors',
  'overseas', 'whereas', 'alas', 'canvas', 'atlas', 'christmas', 'alias', 'bias', 'chaos',
  'chorus', 'circus', 'campus', 'bonus', 'focus', 'lotus', 'minus', 'opus', 'radius', 'status',
  'surplus', 'syllabus', 'virus', 'walrus', 'cactus', 'citrus', 'fungus', 'genius', 'genus',
  'octopus', 'census', 'consensus', 'exodus', 'impetus', 'nucleus', 'papyrus', 'stimulus',
  'versus', 'tennis', 'trellis', 'chassis', 'debris', 'iris', 'pelvis', 'crisis', 'basis',
  'oasis', 'thesis', 'axis', 'analysis', 'diagnosis', 'hypothesis', 'emphasis', 'paralysis',
  'genesis', 'nemesis', 'clothes', 'scissors', 'trousers', 'pants', 'jeans', 'shorts', 'thanks',
  'goods', 'remains', 'surroundings', 'outskirts', 'headquarters', 'premises', 'billiards',
  'measles', 'mumps', 'rabies', 'diabetes', 'hers', 'ours', 'yours', 'theirs', 'its', 'whose',
  'ourselves', 'themselves', 'yourselves',
  // -er / -est false positives
  'after', 'under', 'over', 'never', 'ever', 'water', 'letter', 'better', 'mother', 'father',
  'brother', 'sister', 'flower', 'power', 'tower', 'silver', 'river', 'finger', 'winter',
  'summer', 'dinner', 'corner', 'paper', 'other', 'another', 'together', 'weather', 'whether',
  'further', 'rather', 'either', 'neither', 'however', 'whatever', 'whenever', 'wherever',
  'whoever', 'forever', 'clever', 'fever', 'lever', 'shiver', 'quiver', 'deliver', 'discover',
  'recover', 'cover', 'hover', 'member', 'number', 'remember', 'chamber', 'timber', 'amber',
  'slumber', 'center', 'enter', 'counter', 'chapter', 'character', 'laughter', 'daughter',
  'master', 'mister', 'monster', 'disaster', 'easter', 'oyster', 'cluster', 'blister', 'whisper',
  'temper', 'supper', 'copper', 'pepper', 'slipper', 'proper', 'butter', 'gutter', 'utter',
  'matter', 'chatter', 'shatter', 'scatter', 'flatter', 'bitter', 'glitter', 'litter', 'ladder',
  'shudder', 'murder', 'border', 'order', 'shoulder', 'boulder', 'powder', 'spider', 'consider',
  'wonder', 'thunder', 'wander', 'slender', 'tender', 'render', 'gender', 'cinder', 'hinder',
  'anger', 'danger', 'stranger', 'hunger', 'linger', 'ginger', 'trigger', 'dagger', 'stagger',
  'eager', 'tiger', 'manager', 'messenger', 'passenger', 'hammer', 'glimmer', 'shimmer', 'banner',
  'manner', 'inner', 'outer', 'upper', 'lower', 'former', 'latter', 'super', 'sober', 'suffer',
  'offer', 'differ', 'refer', 'prefer', 'infer', 'confer', 'defer', 'transfer', 'answer',
  'shower', 'drawer', 'lawyer', 'prayer', 'layer', 'career', 'steer', 'cheer', 'sneer', 'peer',
  'deer', 'beer', 'sheer', 'soldier', 'frontier', 'glacier', 'premier', 'feather', 'leather',
  'gather', 'bother', 'smother', 'wither', 'hither', 'whither', 'altogether', 'shelter', 'filter',
  'alter', 'falter', 'minister', 'register', 'sinister', 'canister', 'forest', 'chest', 'guest',
  'interest', 'harvest', 'contest', 'protest', 'request', 'suggest', 'arrest', 'invest', 'digest',
  'honest', 'modest', 'earnest', 'tempest', 'manifest', 'conquest', 'west', 'rest', 'test',
  'nest', 'vest', 'pest', 'zest', 'jest', 'crest', 'wrest', 'priest', 'feast', 'beast', 'yeast',
  'east', 'coast', 'roast', 'toast', 'boast', 'ghost', 'host', 'post', 'cost', 'frost', 'dust',
  'gust', 'just', 'lust', 'must', 'rust', 'crust', 'trust', 'thrust', 'burst', 'first', 'thirst',
  'exist', 'insist', 'resist', 'assist', 'consist', 'persist', 'list', 'mist', 'fist', 'twist',
  'wrist', 'waist', 'moist', 'hoist', 'fast', 'last', 'past', 'cast', 'mast', 'vast', 'blast',
  'breakfast', 'contrast',
]);

// Curated set of gradable 1- and 2-syllable English adjectives (for accurate -er / -est lemmatization)
const GRADABLE_ADJECTIVES = new Set([
  'able', 'angry', 'bad', 'bare', 'big', 'bitter', 'black', 'bland', 'bleak', 'blind',
  'bloody', 'blue', 'blunt', 'bold', 'bossy', 'brave', 'brief', 'bright', 'brisk', 'broad',
  'brown', 'bumpy', 'busy', 'calm', 'cheap', 'chewy', 'chill', 'chilly', 'chubby', 'clean',
  'clear', 'clever', 'close', 'cloudy', 'clumsy', 'coarse', 'cold', 'common', 'cool', 'costly',
  'cozy', 'cranky', 'crazy', 'creepy', 'crisp', 'crispy', 'crude', 'cruel', 'crunchy', 'cute',
  'damp', 'dark', 'deadly', 'deaf', 'dear', 'deep', 'dense', 'dim', 'dirty', 'dizzy',
  'drear', 'dreary', 'dry', 'dull', 'dumb', 'dusty', 'eager', 'early', 'easy', 'empty',
  'faint', 'fair', 'far', 'fast', 'fat', 'feeble', 'few', 'fierce', 'filthy', 'fine',
  'firm', 'fit', 'flat', 'fleet', 'fluffy', 'foggy', 'fond', 'foul', 'free', 'fresh',
  'friendly', 'frosty', 'full', 'funny', 'furry', 'fussy', 'fuzzy', 'gentle', 'ghastly', 'glad',
  'gloomy', 'glossy', 'good', 'grand', 'grave', 'gray', 'greasy', 'great', 'greedy', 'green',
  'grey', 'grim', 'gross', 'grumpy', 'guilty', 'hairy', 'handsome', 'handy', 'happy', 'hard',
  'harsh', 'hasty', 'healthy', 'heavy', 'high', 'hip', 'hoarse', 'hollow', 'holy', 'hot',
  'huge', 'humble', 'hungry', 'icy', 'ill', 'itchy', 'jolly', 'juicy', 'jumpy', 'keen',
  'kind', 'lame', 'large', 'late', 'lazy', 'lean', 'light', 'likely', 'little', 'lively',
  'lonely', 'long', 'loose', 'loud', 'lovely', 'low', 'lucky', 'lumpy', 'lush', 'mad',
  'mean', 'meek', 'mellow', 'merry', 'messy', 'mighty', 'mild', 'misty', 'moist', 'moody',
  'muddy', 'mute', 'narrow', 'nasty', 'near', 'neat', 'needy', 'new', 'nice', 'nimble',
  'noble', 'noisy', 'numb', 'odd', 'oily', 'old', 'pale', 'petty', 'pink', 'plain',
  'pleasant', 'plump', 'plush', 'polite', 'poor', 'pretty', 'proper', 'proud', 'pure', 'quaint',
  'queer', 'quick', 'quiet', 'rainy', 'rare', 'rash', 'raw', 'ready', 'real', 'red',
  'rich', 'ripe', 'risky', 'rosy', 'rough', 'round', 'rude', 'rusty', 'sad', 'safe',
  'salty', 'sane', 'scarce', 'scary', 'shallow', 'sharp', 'sheer', 'shiny', 'short', 'shrewd',
  'shrill', 'shy', 'sick', 'silky', 'silly', 'simple', 'skinny', 'sleek', 'sleepy', 'slender',
  'slick', 'slight', 'slim', 'slow', 'sly', 'small', 'smart', 'smoky', 'smooth', 'snowy',
  'soft', 'sore', 'sound', 'sour', 'spare', 'speedy', 'spicy', 'spooky', 'spry', 'square',
  'stable', 'stale', 'stark', 'steady', 'steep', 'stern', 'stiff', 'still', 'stingy', 'stinky',
  'stormy', 'stout', 'straight', 'strange', 'strict', 'strong', 'sturdy', 'subtle', 'sunny', 'sure',
  'sweaty', 'sweet', 'swift', 'tall', 'tame', 'tan', 'tart', 'tasty', 'tender', 'tense',
  'thick', 'thin', 'thirsty', 'tidy', 'tight', 'timely', 'tiny', 'tough', 'tricky', 'trim',
  'true', 'ugly', 'vague', 'vain', 'vast', 'warm', 'weak', 'wealthy', 'weary', 'weird',
  'well', 'wet', 'white', 'wide', 'wild', 'windy', 'wise', 'witty', 'worthy', 'wry',
  'yellow', 'young',
]);

// Known verbs where stripping -ing/-ed leaves a VC stem that actually takes silent -e
const SILENT_E_STEMS = new Set([
  'ach', 'admir', 'ador', 'advis', 'ag', 'amus', 'analyz', 'apologiz', 'appreciat', 'approv',
  'argu', 'aris', 'arrang', 'arriv', 'assur', 'aton', 'awak', 'bak', 'bath', 'becom', 'behav',
  'believ', 'bik', 'bit', 'blam', 'blaz', 'bor', 'brav', 'breath', 'bridg', 'cag', 'car',
  'carv', 'caus', 'ceas', 'celebrat', 'chang', 'charg', 'chas', 'chid', 'chim', 'chok', 'choos',
  'cit', 'clon', 'clos', 'cloth', 'cod', 'collid', 'combin', 'com', 'communicat', 'compar',
  'compet', 'compil', 'complet', 'compos', 'concentrat', 'conclud', 'confid', 'confin', 'confus',
  'conserv', 'consol', 'continu', 'contriv', 'cop', 'corrod', 'crav', 'creat', 'cring', 'criticiz',
  'cur', 'curv', 'cycl', 'damag', 'danc', 'dar', 'dat', 'deceiv', 'decid', 'declar', 'declin',
  'decorat', 'decreas', 'dedicat', 'deduc', 'defin', 'delet', 'delud', 'delv', 'demonstrat',
  'depriv', 'deriv', 'describ', 'deserv', 'desir', 'despis', 'devis', 'devot', 'dic', 'din',
  'disguis', 'dissolv', 'div', 'divid', 'divorc', 'dodg', 'dominat', 'donat', 'drap', 'driv',
  'dron', 'edg', 'educat', 'eliminat', 'elop', 'elud', 'emerg', 'emphasiz', 'encourag', 'endur',
  'engag', 'engrav', 'enlarg', 'ensur', 'entic', 'eras', 'erod', 'escap', 'estimat', 'evad',
  'evolv', 'exchang', 'excit', 'exclud', 'excus', 'exercis', 'exhal', 'exil', 'expir', 'explod',
  'explor', 'fac', 'fad', 'fascinat', 'fil', 'fir', 'flam', 'flar', 'forc', 'forg', 'forgiv',
  'fram', 'freez', 'fus', 'gap', 'gaz', 'giv', 'glanc', 'glar', 'glid', 'grad', 'griev', 'grip',
  'grop', 'groov', 'guid', 'halv', 'hat', 'hav', 'heav', 'hedg', 'hesitat', 'hid', 'hik', 'hing',
  'hir', 'hop', 'ic', 'ignit', 'ignor', 'illuminat', 'illustrat', 'imagin', 'imitat', 'implor',
  'improv', 'inclin', 'includ', 'increas', 'indicat', 'induc', 'inhal', 'inquir', 'inspir',
  'introduc', 'intrud', 'invad', 'invit', 'involv', 'irritat', 'jok', 'judg', 'kit', 'leas',
  'leav', 'lik', 'lin', 'liv', 'loath', 'locat', 'lodg', 'los', 'loung', 'lov', 'lung', 'lur',
  'mak', 'manag', 'matur', 'meditat', 'memoriz', 'merg', 'mim', 'min', 'mop', 'mov', 'nam',
  'negotiate', 'negotiat', 'nerv', 'not', 'notic', 'nudg', 'obscur', 'observ', 'operat', 'organiz',
  'pac', 'pag', 'pal', 'parad', 'paralyz', 'paus', 'pav', 'penetrat', 'perceiv', 'persuad',
  'phon', 'pierc', 'pil', 'pin', 'pip', 'plac', 'pleas', 'pledg', 'plung', 'pok', 'pos', 'postpon',
  'practic', 'prais', 'prepar', 'preserv', 'presid', 'pric', 'prim', 'produc', 'promis', 'promot',
  'prov', 'provid', 'prun', 'purg', 'pursu', 'quot', 'rac', 'rag', 'rais', 'rang', 'rat', 'rav',
  'realiz', 'receiv', 'recit', 'recogniz', 'reconcil', 'recycl', 'reduc', 'refin', 'refus',
  'rejoic', 'relat', 'releas', 'reliev', 'remov', 'requir', 'rescu', 'reserv', 'resid', 'resolv',
  'restor', 'retir', 'reveng', 'revis', 'reviv', 'revolv', 'rhym', 'rid', 'ris', 'rop', 'rov',
  'rul', 'sav', 'scal', 'scar', 'scor', 'scrap', 'secur', 'seduc', 'seiz', 'separat', 'serv',
  'shad', 'shak', 'sham', 'shap', 'shar', 'shav', 'shin', 'shov', 'sit', 'skat', 'slav', 'slic',
  'slid', 'slop', 'smil', 'smok', 'snar', 'sneez', 'snip', 'snor', 'solv', 'sooth', 'spad', 'spar',
  'spic', 'spik', 'squeez', 'stag', 'star', 'starv', 'stat', 'ston', 'stor', 'strid', 'strik',
  'strip', 'striv', 'submerg', 'suffic', 'summariz', 'suppos', 'surg', 'surpris', 'surviv',
  'swerv', 'swip', 'symboliz', 'tak', 'tam', 'tap', 'teas', 'thriv', 'til', 'tim', 'tir', 'ton',
  'trac', 'trad', 'translat', 'tun', 'twin', 'typ', 'unit', 'urg', 'us', 'valu', 'voic', 'vot',
  'wad', 'wag', 'wak', 'wav', 'weav', 'wedg', 'whin', 'wip', 'wir', 'wov', 'writ', 'zon',
]);

// Known stems where `-ing` / `-ed` does NOT double a consonant (the base genuinely ends in double letter)
const DOUBLE_LETTER_BASES = new Set([
  'add', 'all', 'ball', 'bell', 'bill', 'call', 'chill', 'doll', 'drill', 'dull', 'dwell',
  'ebb', 'egg', 'enroll', 'err', 'fall', 'fell', 'fill', 'full', 'grill', 'hall', 'hell',
  'hill', 'hull', 'install', 'kill', 'lull', 'mill', 'mull', 'null', 'odd', 'pill', 'poll',
  'pull', 'purr', 'quill', 'recall', 'refill', 'roll', 'scroll', 'sell', 'shall', 'shell',
  'shrill', 'skill', 'skull', 'smell', 'spell', 'spill', 'stall', 'still', 'stroll', 'swell',
  'tall', 'tell', 'thrill', 'till', 'toll', 'troll', 'wall', 'well', 'will', 'yell',
  'buzz', 'fizz', 'fuzz', 'jazz', 'puff', 'ruff', 'scoff', 'sniff', 'snuff', 'staff', 'stiff',
  'stuff', 'bluff', 'cuff', 'fluff', 'gruff', 'huff', 'muff', 'pass', 'kiss', 'miss', 'bless',
  'dress', 'press', 'stress', 'guess', 'cross', 'toss', 'boss', 'gloss', 'moss', 'discuss',
  'express', 'impress', 'possess', 'confess', 'dismiss', 'assess', 'obsess', 'process', 'progress',
  'recess', 'suppress', 'oppress', 'depress', 'compress', 'digress', 'regress', 'transgress',
  'address', 'harness', 'witness', 'caress', 'embarrass', 'harass', 'amass', 'bypass', 'encompass',
  'surpass', 'trespass', 'flee', 'free', 'agree', 'see', 'knee', 'tree', 'tee', 'pee', 'woo',
  'coo', 'boo', 'moo', 'shoo', 'tattoo', 'bamboo',
]);

// ---------------------------------------------------------------------------
// 3. Public Normalization & Morphology Analyzer
// ---------------------------------------------------------------------------

/**
 * Clean surrounding punctuation, normalize smart apostrophes, lowercase.
 */
export function normalizeWord(raw) {
  if (raw == null) return '';
  let s = String(raw).trim();
  // Normalize smart apostrophes & backticks to ASCII '
  s = s.replace(/[\u2018\u2019\u201B\u02BC\u2032`]/g, "'");
  // Normalize dashes inside compounds to ASCII hyphen
  s = s.replace(/[\u2010\u2011\u2012\u2013]/g, '-');
  // Strip leading/trailing non-letter characters (including stray quotes/apostrophes/hyphens)
  s = s.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
  return s.toLowerCase();
}

function uniqueList(items) {
  const seen = new Set();
  const out = [];
  for (const x of items) {
    if (x && !seen.has(x)) {
      seen.add(x);
      out.push(x);
    }
  }
  return out;
}

function guessSilentE(stem) {
  if (!stem || stem.length < 2) return false;
  if (SILENT_E_STEMS.has(stem)) return true;
  // Syllabic -le: settl, handl, dazzl, sparkl, rumbl, troubl, cycl
  if (stem.length >= 4 && /[bcdfgkptz]l$/.test(stem) && !/(al|el|il|ol|ul|ll)$/.test(stem)) {
    return true;
  }
  // Ends in v, dg, c (after vowel/n/r), or z (except zz)
  if (stem.endsWith('v')) return true;
  if (stem.endsWith('dg')) return true;
  if (stem.endsWith('c') && stem.length >= 3 && /[aeiounr]c$/.test(stem)) return true;
  if (stem.endsWith('z') && !stem.endsWith('zz') && stem.length >= 3) return true;
  // -ang/-eng/-ing/-ong/-ung with soft g (chang, rang, arrang, plung, hing, cring, aveng, challeng)
  if (/(chang|rang|plung|lung|loung|spong|hing|cring|fring|aveng|reveng|challeng|scaveng)$/.test(stem)) {
    return true;
  }
  // -at, -iz, -yz, -ut (consonant+at/ut in 2+ syllable stems) and Latinate silent-e stems
  if (stem.length >= 5 && /[^aeiou](at|ut)$/.test(stem)) {
    return true;
  }
  if (/(iz|yz|duc|clud|vad|sid|vid|scrib|spir|quir|mir|plor|stor|cur|sur|serv|solv|volv)$/.test(stem)) {
    return true;
  }
  return false;
}

function undoVerbSuffix(clean, suffixLen) {
  const stem = clean.slice(0, -suffixLen);
  const candidates = [];
  if (stem.length < 2) return [clean];

  // Check doubled final consonant (running -> run, stopped -> stop, preferred -> prefer)
  const last = stem[stem.length - 1];
  const prev = stem[stem.length - 2];
  if (
    stem.length >= 3 &&
    last === prev &&
    isConsonant(last) &&
    !DOUBLE_LETTER_BASES.has(stem) &&
    last !== 's' &&
    last !== 'f' &&
    last !== 'z'
  ) {
    const undoubled = stem.slice(0, -1);
    if (DOUBLING_VERBS.has(undoubled) || last !== 'l' || /(travel|cancel|model|label|level|marvel|quarrel|signal|control|patrol|compel|repel|expel|propel|excel|rebel)$/.test(undoubled)) {
      candidates.push(undoubled);
      candidates.push(stem);
      return uniqueList(candidates);
    }
  }

  // -ck -> -c (panicking -> panic, mimicked -> mimic)
  if (stem.endsWith('ck') && /(panic|picnic|mimic|traffic|frolic)k$/.test(stem)) {
    candidates.push(stem.slice(0, -1));
  }

  // Silent -e restoration
  if (guessSilentE(stem)) {
    candidates.push(stem + 'e');
    candidates.push(stem);
  } else {
    candidates.push(stem);
    // Offer +e as secondary candidate if VC ending (for dictionary fallback)
    if (
      stem.length >= 3 &&
      isConsonant(last) &&
      last !== 'w' &&
      last !== 'x' &&
      last !== 'y' &&
      isVowel(prev) &&
      isConsonant(stem[stem.length - 3])
    ) {
      candidates.push(stem + 'e');
    }
  }
  return uniqueList(candidates);
}

/**
 * Analyze an English word form: contractions, irregular verbs, irregular plurals,
 * irregular comparatives, and regular inflections without mangling protected base words.
 */
export function analyzeWordForm(rawWord) {
  const original = rawWord == null ? '' : String(rawWord);
  const clean = normalizeWord(original);

  if (!clean) {
    return {
      original,
      clean: '',
      lemma: '',
      candidateLemmas: [],
      posHint: null,
      formNote: null,
      isIrregular: false,
    };
  }

  // 1. Contractions
  if (Object.prototype.hasOwnProperty.call(CONTRACTIONS, clean)) {
    const c = CONTRACTIONS[clean];
    return {
      original,
      clean,
      lemma: c.lemma,
      candidateLemmas: uniqueList([c.lemma, clean]),
      posHint: c.pos,
      formNote: c.note,
      isIrregular: Boolean(IRREGULAR_VERBS[c.lemma]),
    };
  }

  // Possessive 's (e.g. king's, nightingale's, della's)
  if (clean.endsWith("'s") && clean.length > 3) {
    const base = clean.slice(0, -2);
    return {
      original,
      clean,
      lemma: base,
      candidateLemmas: uniqueList([base, clean]),
      posHint: 'noun',
      formNote: `притяжательная форма (или сокращение is/has) от ${base}`,
      isIrregular: false,
    };
  }

  // 2. Special high-frequency verb forms (be, have, do, go, modals)
  if (Object.prototype.hasOwnProperty.call(SPECIAL_VERB_FORMS, clean)) {
    const sp = SPECIAL_VERB_FORMS[clean];
    return {
      original,
      clean,
      lemma: sp.lemma,
      candidateLemmas: uniqueList([sp.lemma, clean]),
      posHint: 'verb',
      formNote: sp.note,
      isIrregular: true,
    };
  }

  // 3. Homographs where noun/adjective is primary in literary texts (rose, ground, wound, bound, bit)
  if (Object.prototype.hasOwnProperty.call(HOMOGRAPH_NOUN_FIRST, clean)) {
    const h = HOMOGRAPH_NOUN_FIRST[clean];
    return {
      original,
      clean,
      lemma: h.lemma,
      candidateLemmas: uniqueList([h.lemma, h.altVerb]),
      posHint: h.pos,
      formNote: h.note,
      isIrregular: true,
    };
  }

  // 4. Irregular plurals (check before regular -s; handle lives/leaves dual note!)
  if (IRREG_PLURAL_TO_SINGULAR.has(clean)) {
    const sing = IRREG_PLURAL_TO_SINGULAR.get(clean);
    if (clean === 'leaves') {
      return {
        original,
        clean,
        lemma: 'leaf',
        candidateLemmas: ['leaf', 'leave', 'leaves'],
        posHint: 'noun',
        formNote: 'мн. ч. от leaf (также 3-е л. ед. ч. глагола leave)',
        isIrregular: true,
      };
    }
    if (clean === 'lives') {
      return {
        original,
        clean,
        lemma: 'life',
        candidateLemmas: ['life', 'live', 'lives'],
        posHint: 'noun',
        formNote: 'мн. ч. от life (также 3-е л. ед. ч. глагола live)',
        isIrregular: true,
      };
    }
    return {
      original,
      clean,
      lemma: sing,
      candidateLemmas: uniqueList([sing, clean]),
      posHint: 'noun',
      formNote: `неправильное мн. ч. от ${sing}`,
      isIrregular: true,
    };
  }

  // 5. Irregular comparatives & superlatives
  if (Object.prototype.hasOwnProperty.call(IRREGULAR_COMPARATIVES, clean)) {
    const cmp = IRREGULAR_COMPARATIVES[clean];
    return {
      original,
      clean,
      lemma: cmp.lemma,
      candidateLemmas: uniqueList([clean, cmp.lemma]),
      posHint: 'adjective',
      formNote: cmp.degree,
      isIrregular: true,
    };
  }

  // 6. Base form of an irregular verb (e.g. go, write, buy, stand, put, cut, read)
  if (Object.prototype.hasOwnProperty.call(IRREGULAR_VERBS, clean)) {
    // Note: some words like 'lay' or 'found' or 'saw' are both a base verb AND V2 of another verb!
    if (Object.prototype.hasOwnProperty.call(HOMOGRAPH_VERB_NOTE, clean)) {
      const pastEntries = IRREGULAR_PAST_INDEX.get(clean) || [];
      const primaryVerb = pastEntries[0]?.base || clean;
      return {
        original,
        clean,
        lemma: primaryVerb,
        candidateLemmas: uniqueList([primaryVerb, clean]),
        posHint: 'verb',
        formNote: HOMOGRAPH_VERB_NOTE[clean],
        isIrregular: true,
      };
    }
    return {
      original,
      clean,
      lemma: clean,
      candidateLemmas: [clean],
      posHint: 'verb',
      formNote: null,
      isIrregular: true,
    };
  }

  // 7. Irregular verb V2 / V3 / V-ing / 3rd-person forms
  const pastMatches = IRREGULAR_PAST_INDEX.get(clean) || [];
  const partMatches = IRREGULAR_PARTICIPLE_INDEX.get(clean) || [];
  if (pastMatches.length > 0 || partMatches.length > 0) {
    const entry = pastMatches[0] || partMatches[0];
    const isV2 = pastMatches.some((e) => e.base === entry.base);
    const isV3 = partMatches.some((e) => e.base === entry.base);
    let formNote;
    if (Object.prototype.hasOwnProperty.call(HOMOGRAPH_VERB_NOTE, clean)) {
      formNote = HOMOGRAPH_VERB_NOTE[clean];
    } else if (isV2 && isV3) {
      formNote = `Past Simple / Past Participle (V2/V3) от глагола ${entry.base}`;
    } else if (isV2) {
      formNote = `Past Simple (V2) от глагола ${entry.base}`;
    } else {
      formNote = `Past Participle (V3) от глагола ${entry.base}`;
    }
    return {
      original,
      clean,
      lemma: entry.base,
      candidateLemmas: uniqueList([entry.base, clean]),
      posHint: 'verb',
      formNote,
      isIrregular: true,
    };
  }

  if (IRREGULAR_ING_INDEX.has(clean)) {
    const entry = IRREGULAR_ING_INDEX.get(clean);
    return {
      original,
      clean,
      lemma: entry.base,
      candidateLemmas: uniqueList([entry.base, clean]),
      posHint: 'verb',
      formNote: `форма -ing от глагола ${entry.base}`,
      isIrregular: true,
    };
  }

  if (IRREGULAR_3RD_INDEX.has(clean)) {
    const entry = IRREGULAR_3RD_INDEX.get(clean);
    return {
      original,
      clean,
      lemma: entry.base,
      candidateLemmas: uniqueList([entry.base, clean]),
      posHint: 'verb',
      formNote: `3-е лицо ед. ч. от глагола ${entry.base}`,
      isIrregular: true,
    };
  }

  // 8. Protected base words check (do NOT strip suffixes from protected base words)
  if (PROTECTED_BASE_WORDS.has(clean) || clean.length <= 3) {
    return {
      original,
      clean,
      lemma: clean,
      candidateLemmas: [clean],
      posHint: null,
      formNote: null,
      isIrregular: false,
    };
  }

  // 9. Regular Inflections

  // 9a. -ied -> -y (tried, carried, studied, cried, hurried, worried, married)
  if (clean.endsWith('ied') && clean.length >= 5) {
    const base = clean.slice(0, -3) + 'y';
    return {
      original,
      clean,
      lemma: base,
      candidateLemmas: uniqueList([base, clean]),
      posHint: 'verb',
      formNote: `Past Simple / V3 от глагола ${base}`,
      isIrregular: false,
    };
  }

  // 9b. -ed (walked, stopped, smiled, opened, died, tied)
  if (clean.endsWith('ed') && clean.length >= 4) {
    // Special 4-letter -ied verbs: died -> die, lied -> lie, tied -> tie, vied -> vie
    if (/^(died|lied|tied|vied)$/.test(clean)) {
      const base = clean.slice(0, -1);
      return {
        original,
        clean,
        lemma: base,
        candidateLemmas: uniqueList([base, clean]),
        posHint: 'verb',
        formNote: `Past Simple / V3 от глагола ${base}`,
        isIrregular: false,
      };
    }
    const candidates = undoVerbSuffix(clean, 2);
    const lemma = candidates[0];
    return {
      original,
      clean,
      lemma,
      candidateLemmas: uniqueList([...candidates, clean]),
      posHint: 'verb',
      formNote: `Past Simple / V3 от глагола ${lemma}`,
      isIrregular: false,
    };
  }

  // 9c. -ing (running, stopping, making, walking, dying, lying, tying)
  if (clean.endsWith('ing') && clean.length >= 5) {
    if (/^(dying|lying|tying|vying|untying|outlying|underlying|overlying)$/.test(clean)) {
      const base = clean.slice(0, -4) + 'ie';
      return {
        original,
        clean,
        lemma: base,
        candidateLemmas: uniqueList([base, clean]),
        posHint: 'verb',
        formNote: `форма -ing от глагола ${base}`,
        isIrregular: Boolean(IRREGULAR_VERBS[base]),
      };
    }
    const candidates = undoVerbSuffix(clean, 3);
    const lemma = candidates[0];
    return {
      original,
      clean,
      lemma,
      candidateLemmas: uniqueList([...candidates, clean]),
      posHint: 'verb',
      formNote: `форма -ing от глагола ${lemma}`,
      isIrregular: Boolean(IRREGULAR_VERBS[lemma]),
    };
  }

  // 9d. -ies -> -y (stories, cries, tries, ladies, cities, carries) or 4-letter -ies -> -ie (dies, lies, ties, pies)
  if (clean.endsWith('ies') && clean.length >= 4) {
    if (/^(dies|lies|ties|pies|vies)$/.test(clean)) {
      const base = clean.slice(0, -1);
      return {
        original,
        clean,
        lemma: base,
        candidateLemmas: uniqueList([base, clean]),
        posHint: null,
        formNote: `мн. ч. / 3-е л. ед. ч. от ${base}`,
        isIrregular: false,
      };
    }
    if (clean.length >= 5) {
      const base = clean.slice(0, -3) + 'y';
      return {
        original,
        clean,
        lemma: base,
        candidateLemmas: uniqueList([base, clean]),
        posHint: null,
        formNote: `мн. ч. / 3-е л. ед. ч. от ${base}`,
        isIrregular: false,
      };
    }
  }

  // 9e. -es (watches, washes, boxes, buzzes, glasses, heroes, potatoes)
  if (clean.endsWith('es') && clean.length >= 4) {
    if (/(ches|shes|xes|zes|sses)$/.test(clean)) {
      const base = clean.slice(0, -2);
      return {
        original,
        clean,
        lemma: base,
        candidateLemmas: uniqueList([base, clean]),
        posHint: null,
        formNote: `мн. ч. / 3-е л. ед. ч. от ${base}`,
        isIrregular: false,
      };
    }
    if (clean.endsWith('oes') && clean.length >= 5) {
      const baseNoEs = clean.slice(0, -2);
      const baseNoS = clean.slice(0, -1);
      const primary = NOUNS_OES_PLURAL.has(baseNoEs) || baseNoEs === 'echo' ? baseNoEs : baseNoS;
      return {
        original,
        clean,
        lemma: primary,
        candidateLemmas: uniqueList([primary, baseNoEs, baseNoS, clean]),
        posHint: null,
        formNote: `мн. ч. / 3-е л. ед. ч. от ${primary}`,
        isIrregular: false,
      };
    }
  }

  // 9f. Regular -s (protect -ous, -ness, -less, -ss, -is, -us, -ics, -wards, -ways)
  if (
    clean.endsWith('s') &&
    clean.length >= 4 &&
    !/(ous|ness|less|ss|is|us|ics|wards|ways)$/.test(clean)
  ) {
    const base = clean.slice(0, -1);
    return {
      original,
      clean,
      lemma: base,
      candidateLemmas: uniqueList([base, clean]),
      posHint: null,
      formNote: `мн. ч. / 3-е л. ед. ч. от ${base}`,
      isIrregular: false,
    };
  }

  // 9g. Comparatives (-ier / -er) & Superlatives (-iest / -est) validated against gradable adjectives
  if (clean.endsWith('iest') && clean.length >= 6) {
    const base = clean.slice(0, -4) + 'y';
    return {
      original,
      clean,
      lemma: base,
      candidateLemmas: uniqueList([base, clean]),
      posHint: 'adjective',
      formNote: `превосходная степень от ${base}`,
      isIrregular: false,
    };
  }

  if (clean.endsWith('est') && clean.length >= 5) {
    const stem = clean.slice(0, -3);
    const possibleBases = [];
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && isConsonant(stem[stem.length - 1])) {
      possibleBases.push(stem.slice(0, -1));
    }
    possibleBases.push(stem, stem + 'e');
    const matched = possibleBases.find((b) => GRADABLE_ADJECTIVES.has(b));
    if (matched) {
      return {
        original,
        clean,
        lemma: matched,
        candidateLemmas: uniqueList([matched, clean]),
        posHint: 'adjective',
        formNote: `превосходная степень от ${matched}`,
        isIrregular: false,
      };
    }
  }

  if (clean.endsWith('ier') && clean.length >= 5) {
    const base = clean.slice(0, -3) + 'y';
    if (GRADABLE_ADJECTIVES.has(base)) {
      return {
        original,
        clean,
        lemma: base,
        candidateLemmas: uniqueList([base, clean]),
        posHint: 'adjective',
        formNote: `сравнительная степень от ${base}`,
        isIrregular: false,
      };
    }
  }

  if (clean.endsWith('er') && clean.length >= 4) {
    const stem = clean.slice(0, -2);
    const possibleBases = [];
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2] && isConsonant(stem[stem.length - 1])) {
      possibleBases.push(stem.slice(0, -1));
    }
    possibleBases.push(stem, stem + 'e');
    const matched = possibleBases.find((b) => GRADABLE_ADJECTIVES.has(b));
    if (matched) {
      return {
        original,
        clean,
        lemma: matched,
        candidateLemmas: uniqueList([matched, clean]),
        posHint: 'adjective',
        formNote: `сравнительная степень от ${matched}`,
        isIrregular: false,
      };
    }
  }

  // Default: base word
  return {
    original,
    clean,
    lemma: clean,
    candidateLemmas: [clean],
    posHint: null,
    formNote: null,
    isIrregular: false,
  };
}

// ---------------------------------------------------------------------------
// 4. Verb Grammar Builder (V1/V2/V3/V-ing/3rd + Conjugations + 12 Active + 4 Passive Tenses)
// ---------------------------------------------------------------------------

function primaryForm(str) {
  return String(str || '').split('/')[0].trim();
}

export function buildVerbGrammar(baseVerb) {
  const base = normalizeWord(baseVerb);
  if (!base) return null;

  const irreg = Object.prototype.hasOwnProperty.call(IRREGULAR_VERBS, base)
    ? IRREGULAR_VERBS[base]
    : null;
  const isIrregular = Boolean(irreg);
  const isModal = MODAL_VERBS.has(base);

  const past = irreg ? irreg.past : computeRegularPast(base);
  const participle = irreg ? irreg.participle : computeRegularPast(base);
  const gerund = irreg ? irreg.gerund : computeGerund(base);
  const thirdPerson = irreg ? irreg.thirdPerson : computeThirdPerson(base);
  const ruGloss = irreg ? irreg.ru : '';

  const v1 = base;
  const v2Primary = primaryForm(past);
  const v3Primary = primaryForm(participle);

  // Present & Past conjugations
  let conjugationPresent;
  let conjugationPast;

  if (base === 'be') {
    conjugationPresent = [
      { pronoun: 'I', form: 'am' },
      { pronoun: 'You', form: 'are' },
      { pronoun: 'He / She / It', form: 'is' },
      { pronoun: 'We', form: 'are' },
      { pronoun: 'They', form: 'are' },
    ];
    conjugationPast = [
      { pronoun: 'I', form: 'was' },
      { pronoun: 'You', form: 'were' },
      { pronoun: 'He / She / It', form: 'was' },
      { pronoun: 'We', form: 'were' },
      { pronoun: 'They', form: 'were' },
    ];
  } else if (isModal) {
    conjugationPresent = [
      { pronoun: 'I', form: base },
      { pronoun: 'You', form: base },
      { pronoun: 'He / She / It', form: base },
      { pronoun: 'We', form: base },
      { pronoun: 'They', form: base },
    ];
    conjugationPast = [
      { pronoun: 'I', form: v2Primary },
      { pronoun: 'You', form: v2Primary },
      { pronoun: 'He / She / It', form: v2Primary },
      { pronoun: 'We', form: v2Primary },
      { pronoun: 'They', form: v2Primary },
    ];
  } else {
    conjugationPresent = [
      { pronoun: 'I', form: v1 },
      { pronoun: 'You', form: v1 },
      { pronoun: 'He / She / It', form: thirdPerson },
      { pronoun: 'We', form: v1 },
      { pronoun: 'They', form: v1 },
    ];
    conjugationPast = [
      { pronoun: 'I', form: v2Primary },
      { pronoun: 'You', form: v2Primary },
      { pronoun: 'He / She / It', form: v2Primary },
      { pronoun: 'We', form: v2Primary },
      { pronoun: 'They', form: v2Primary },
    ];
  }

  // 12 Active + 4 Passive Tenses
  let tenses;
  if (base === 'be') {
    tenses = [
      { group: 'Present', name: 'Present Simple', formula: 'am / is / are', example: 'She is ready to start.', ru: 'Состояние или факт в настоящем' },
      { group: 'Present', name: 'Present Continuous', formula: 'am / is / are + being', example: 'He is being very careful today.', ru: 'Временное поведение прямо сейчас' },
      { group: 'Present', name: 'Present Perfect', formula: 'have / has + been', example: 'They have been here since morning.', ru: 'Состояние, длящееся к настоящему моменту' },
      { group: 'Present', name: 'Present Perfect Continuous', formula: '— (не употребляется)', example: 'I have been tired all day. (используется Present Perfect)', ru: 'Для глагола be используется Present Perfect' },
      { group: 'Past', name: 'Past Simple', formula: 'was / were', example: 'She was at home yesterday.', ru: 'Состояние или факт в прошлом' },
      { group: 'Past', name: 'Past Continuous', formula: 'was / were + being', example: 'He was being polite at the meeting.', ru: 'Временное поведение в момент в прошлом' },
      { group: 'Past', name: 'Past Perfect', formula: 'had + been', example: 'We had been friends for years before that.', ru: 'Состояние до определённого момента в прошлом' },
      { group: 'Past', name: 'Past Perfect Continuous', formula: '— (не употребляется)', example: 'She had been away for a week.', ru: 'Для глагола be используется Past Perfect' },
      { group: 'Future', name: 'Future Simple', formula: 'will + be', example: 'I will be there at five.', ru: 'Состояние или факт в будущем' },
      { group: 'Future', name: 'Future Continuous', formula: 'will be + (прилаг./сущ.)', example: 'They will be waiting for us.', ru: 'Глагол be служит вспомогательным для Continuous' },
      { group: 'Future', name: 'Future Perfect', formula: 'will have + been', example: 'By June, he will have been here a year.', ru: 'Длительность состояния к моменту в будущем' },
      { group: 'Future', name: 'Future Perfect Continuous', formula: '— (не употребляется)', example: 'By May, she will have been in London for ten years.', ru: 'Для глагола be используется Future Perfect' },
      { group: 'Passive', name: 'Present Simple Passive', formula: 'am / is / are + V3', example: 'The book is read by millions.', ru: 'Глагол be образует пассивный залог других глаголов' },
      { group: 'Passive', name: 'Past Simple Passive', formula: 'was / were + V3', example: 'The letter was written yesterday.', ru: 'Прошедший пассив (was / were + V3)' },
      { group: 'Passive', name: 'Future Simple Passive', formula: 'will be + V3', example: 'The work will be finished soon.', ru: 'Будущий пассив (will be + V3)' },
      { group: 'Passive', name: 'Present Perfect Passive', formula: 'have / has been + V3', example: 'The decision has already been made.', ru: 'Завершённый пассив (have / has been + V3)' },
    ];
  } else if (isModal) {
    tenses = [
      { group: 'Present', name: 'Present Simple (Modal)', formula: `${v1} + V1`, example: `She ${v1} do it easily.`, ru: 'Модальный глагол с инфинитивом без to' },
      { group: 'Present', name: 'Present Continuous (Modal)', formula: `${v1} + be + V-ing`, example: `He ${v1} be working right now.`, ru: 'Предположение о действии прямо сейчас' },
      { group: 'Present', name: 'Present Perfect (Modal)', formula: `${v1} + have + V3`, example: `They ${v1} have arrived already.`, ru: 'Оценка или предположение о прошлом действии' },
      { group: 'Present', name: 'Present Perfect Continuous', formula: `${v1} + have been + V-ing`, example: `She ${v1} have been waiting for hours.`, ru: 'Предположение о длительном действии' },
      { group: 'Past', name: 'Past Form', formula: `${v2Primary} + V1`, example: `She ${v2Primary} help us yesterday.`, ru: 'Прошедшая или вежливая форма модального глагола' },
      { group: 'Past', name: 'Past Continuous (Modal)', formula: `${v2Primary} + be + V-ing`, example: `He ${v2Primary} be reading at that moment.`, ru: 'Процесс с модальным оттенком' },
      { group: 'Past', name: 'Past Perfect (Modal)', formula: `${v2Primary} + have + V3`, example: `You ${v2Primary} have told me earlier.`, ru: 'Сожаление или догадка о прошлом' },
      { group: 'Past', name: 'Past Perfect Continuous', formula: `${v2Primary} + have been + V-ing`, example: `They ${v2Primary} have been living there.`, ru: 'Длительное действие в прошлом с модальным оттенком' },
      { group: 'Future', name: 'Future Meaning', formula: `${v1} + V1 (завтра/скоро)`, example: `We ${v1} meet tomorrow.`, ru: 'Модальные глаголы не сочетаются с will; будущее выражается контекстом' },
      { group: 'Future', name: 'Future Continuous (Modal)', formula: `${v1} + be + V-ing`, example: `I ${v1} be leaving soon.`, ru: 'Запланированный процесс в будущем' },
      { group: 'Future', name: 'Future Perfect (Modal)', formula: `${v1} + have + V3`, example: `By noon, she ${v1} have finished.`, ru: 'Завершение к будущему моменту' },
      { group: 'Future', name: 'Future Perfect Continuous', formula: `${v1} + have been + V-ing`, example: `By May, he ${v1} have been studying a year.`, ru: 'Длительность к будущему моменту' },
      { group: 'Passive', name: 'Present Modal Passive', formula: `${v1} + be + V3`, example: `This problem ${v1} be solved quickly.`, ru: 'Страдательный залог с модальным глаголом' },
      { group: 'Passive', name: 'Past Modal Passive', formula: `${v2Primary} + be + V3`, example: `The door ${v2Primary} be opened from inside.`, ru: 'Прошедший пассив с модальным глаголом' },
      { group: 'Passive', name: 'Perfect Modal Passive', formula: `${v1} + have been + V3`, example: `The message ${v1} have been sent earlier.`, ru: 'Совершённый пассив с модальным глаголом' },
      { group: 'Passive', name: 'Past Perfect Modal Passive', formula: `${v2Primary} + have been + V3`, example: `It ${v2Primary} have been done differently.`, ru: 'Сослагательный пассив в прошлом' },
    ];
  } else {
    const isIntrans = INTRANSITIVE_VERBS.has(base);
    const passiveHint = isIntrans ? ' (непереходный глагол: пассив употребляется редко / с предлогом)' : '';

    tenses = [
      // Present (4)
      {
        group: 'Present',
        name: 'Present Simple',
        formula: `V1 / ${thirdPerson}`,
        example: `I ${v1} every day. / She ${thirdPerson} often.`,
        ru: 'Регулярное действие, факт, привычка',
      },
      {
        group: 'Present',
        name: 'Present Continuous',
        formula: `am / is / are + ${gerund}`,
        example: `She is ${gerund} right now.`,
        ru: 'Действие происходит прямо сейчас',
      },
      {
        group: 'Present',
        name: 'Present Perfect',
        formula: `have / has + ${v3Primary}`,
        example: `They have already ${v3Primary}.`,
        ru: 'Результат к настоящему моменту, жизненный опыт',
      },
      {
        group: 'Present',
        name: 'Present Perfect Continuous',
        formula: `have / has been + ${gerund}`,
        example: `He has been ${gerund} for two hours.`,
        ru: 'Действие началось в прошлом и длится до сих пор',
      },
      // Past (4)
      {
        group: 'Past',
        name: 'Past Simple',
        formula: `V2 (${v2Primary})`,
        example: `She ${v2Primary} yesterday.`,
        ru: 'Завершённое действие в прошлом',
      },
      {
        group: 'Past',
        name: 'Past Continuous',
        formula: `was / were + ${gerund}`,
        example: `They were ${gerund} at eight o'clock.`,
        ru: 'Длительный процесс в момент в прошлом',
      },
      {
        group: 'Past',
        name: 'Past Perfect',
        formula: `had + ${v3Primary}`,
        example: `He had ${v3Primary} before we arrived.`,
        ru: 'Действие завершилось раньше другого события в прошлом',
      },
      {
        group: 'Past',
        name: 'Past Perfect Continuous',
        formula: `had been + ${gerund}`,
        example: `She had been ${gerund} all morning.`,
        ru: 'Длительное действие до определённого момента в прошлом',
      },
      // Future (4)
      {
        group: 'Future',
        name: 'Future Simple',
        formula: `will + ${v1}`,
        example: `I will ${v1} tomorrow.`,
        ru: 'Решение, прогноз или обещание на будущее',
      },
      {
        group: 'Future',
        name: 'Future Continuous',
        formula: `will be + ${gerund}`,
        example: `At noon, they will be ${gerund}.`,
        ru: 'Процесс в конкретный момент будущего',
      },
      {
        group: 'Future',
        name: 'Future Perfect',
        formula: `will have + ${v3Primary}`,
        example: `By Friday, she will have ${v3Primary}.`,
        ru: 'Действие завершится к определённому моменту в будущем',
      },
      {
        group: 'Future',
        name: 'Future Perfect Continuous',
        formula: `will have been + ${gerund}`,
        example: `By June, I will have been ${gerund} for a year.`,
        ru: 'Длительность действия к моменту в будущем',
      },
      // Passive (4)
      {
        group: 'Passive',
        name: 'Present Simple Passive',
        formula: `am / is / are + ${v3Primary}`,
        example: isIntrans ? `Схема: is / are ${v3Primary}` : `It is ${v3Primary} every day.`,
        ru: `Страдательный залог в настоящем${passiveHint}`,
      },
      {
        group: 'Passive',
        name: 'Past Simple Passive',
        formula: `was / were + ${v3Primary}`,
        example: isIntrans ? `Схема: was / were ${v3Primary}` : `It was ${v3Primary} last week.`,
        ru: `Страдательный залог в прошедшем${passiveHint}`,
      },
      {
        group: 'Passive',
        name: 'Future Simple Passive',
        formula: `will be + ${v3Primary}`,
        example: isIntrans ? `Схема: will be ${v3Primary}` : `It will be ${v3Primary} soon.`,
        ru: `Страдательный залог в будущем${passiveHint}`,
      },
      {
        group: 'Passive',
        name: 'Present Perfect Passive',
        formula: `have / has been + ${v3Primary}`,
        example: isIntrans ? `Схема: has been ${v3Primary}` : `It has already been ${v3Primary}.`,
        ru: `Результат в страдательном залоге${passiveHint}`,
      },
    ];
  }

  return {
    base,
    past,
    participle,
    gerund,
    thirdPerson,
    isIrregular,
    isModal,
    ruGloss,
    forms: {
      v1: base,
      v2: past,
      v3: participle,
      ing: gerund,
      s: thirdPerson,
    },
    conjugationPresent,
    conjugationPast,
    tenses,
  };
}

// ---------------------------------------------------------------------------
// 5. Noun & Adjective Grammar Builders
// ---------------------------------------------------------------------------

export function buildNounGrammar(baseNoun) {
  const singular = normalizeWord(baseNoun);
  if (!singular) return null;

  if (INVARIANT_PLURAL_NOUNS.has(singular)) {
    return {
      singular,
      plural: singular,
      isIrregular: true,
      note: 'форма единственного и множественного числа совпадает',
    };
  }

  if (SINGULAR_TO_IRREG_PLURAL.has(singular)) {
    return {
      singular,
      plural: SINGULAR_TO_IRREG_PLURAL.get(singular),
      isIrregular: true,
    };
  }

  let plural;
  if (/(s|ss|sh|x|z)$/.test(singular) || (singular.endsWith('ch') && !/(stomach|monarch|epoch)$/.test(singular))) {
    plural = singular + 'es';
  } else if (singular.endsWith('y') && singular.length >= 2 && isConsonant(singular[singular.length - 2])) {
    plural = singular.slice(0, -1) + 'ies';
  } else if (NOUNS_OES_PLURAL.has(singular)) {
    plural = singular + 'es';
  } else {
    plural = singular + 's';
  }

  return {
    singular,
    plural,
    isIrregular: false,
  };
}

function approxSyllables(word) {
  const cleaned = word.toLowerCase().replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const matches = cleaned.match(/[aeiouy]{1,2}/g);
  return matches ? matches.length : 1;
}

const ADJ_DOUBLING = new Set([
  'big', 'hot', 'sad', 'mad', 'glad', 'bad', 'red', 'fat', 'flat', 'wet',
  'thin', 'dim', 'slim', 'trim', 'grim', 'fit', 'tan', 'hip',
]);

export function buildAdjectiveGrammar(baseAdj) {
  const base = normalizeWord(baseAdj);
  if (!base) return null;

  if (Object.prototype.hasOwnProperty.call(IRREGULAR_ADJ_TABLE, base)) {
    const row = IRREGULAR_ADJ_TABLE[base];
    return {
      base,
      comparative: row.comparative,
      superlative: row.superlative,
      isIrregular: true,
    };
  }

  const syllables = approxSyllables(base);
  const takesSuffix =
    syllables <= 1 ||
    (syllables === 2 && (base.endsWith('y') || /(le|ow|er)$/.test(base) || GRADABLE_ADJECTIVES.has(base)));

  // Protect multi-syllable Latinate/participial adjectives ending in -ful, -less, -ous, -ive, -ed, -ing, -ic, -al
  const forceMoreMost = /(ful|less|ous|ive|ing|ed|ic|al|ant|ent|ish|ary|ory)$/.test(base) && !GRADABLE_ADJECTIVES.has(base);

  if (forceMoreMost || !takesSuffix) {
    return {
      base,
      comparative: `more ${base}`,
      superlative: `most ${base}`,
      isIrregular: false,
    };
  }

  let comparative;
  let superlative;
  if (base.endsWith('e')) {
    comparative = base + 'r';
    superlative = base + 'st';
  } else if (base.endsWith('y') && base.length >= 2 && isConsonant(base[base.length - 2])) {
    comparative = base.slice(0, -1) + 'ier';
    superlative = base.slice(0, -1) + 'iest';
  } else if (ADJ_DOUBLING.has(base)) {
    const c = base[base.length - 1];
    comparative = base + c + 'er';
    superlative = base + c + 'est';
  } else {
    comparative = base + 'er';
    superlative = base + 'est';
  }

  return {
    base,
    comparative,
    superlative,
    isIrregular: false,
  };
}

// ---------------------------------------------------------------------------
// 6. Curated Phrasal Verbs Database (72 high-frequency verbs)
// ---------------------------------------------------------------------------
const PHRASAL_VERBS_DB = {
  ask: [
    { phrase: 'ask out', ru: 'пригласить на свидание', exampleEn: 'He finally asked her out to dinner.', exampleRu: 'Он наконец пригласил её на ужин.' },
    { phrase: 'ask around', ru: 'поспрашивать вокруг, разузнать', exampleEn: 'I will ask around to see if anyone knows.', exampleRu: 'Я поспрашиваю, может, кто-нибудь знает.' },
    { phrase: 'ask for', ru: 'просить о чём-либо', exampleEn: 'She asked for a glass of water.', exampleRu: 'Она попросила стакан воды.' },
  ],
  back: [
    { phrase: 'back up', ru: 'поддержать; сделать резервную копию; сдать назад', exampleEn: 'Her friends backed her up.', exampleRu: 'Друзья поддержали её.' },
    { phrase: 'back down', ru: 'отступить, уступить', exampleEn: 'Neither side was willing to back down.', exampleRu: 'Ни одна сторона не хотела уступать.' },
    { phrase: 'back out', ru: 'отказаться от обещания, пойти на попятную', exampleEn: 'He backed out of the deal at the last minute.', exampleRu: 'Он отказался от сделки в последнюю минуту.' },
  ],
  be: [
    { phrase: 'be over', ru: 'закончиться', exampleEn: 'The storm will be over soon.', exampleRu: 'Буря скоро закончится.' },
    { phrase: 'be up to', ru: 'затевать; зависеть от кого-либо', exampleEn: 'It is up to you to decide.', exampleRu: 'Решать тебе.' },
    { phrase: 'be off', ru: 'уходить, отправляться; испортиться', exampleEn: 'I must be off now, it is getting late.', exampleRu: 'Мне пора идти, уже поздно.' },
    { phrase: 'be into', ru: 'увлекаться чем-либо', exampleEn: 'She is really into classic literature.', exampleRu: 'Она очень увлекается классической литературой.' },
  ],
  blow: [
    { phrase: 'blow up', ru: 'взорваться; вспылить; надуть', exampleEn: 'He blew up when he heard the news.', exampleRu: 'Он вспылил, когда услышал новости.' },
    { phrase: 'blow out', ru: 'задуть (свечу, огонь)', exampleEn: 'Make a wish and blow out the candles.', exampleRu: 'Загадай желание и задуй свечи.' },
    { phrase: 'blow over', ru: 'утихнуть, забыться (о скандале, буре)', exampleEn: 'The scandal will soon blow over.', exampleRu: 'Скандал скоро утихнет.' },
  ],
  break: [
    { phrase: 'break down', ru: 'сломаться; не выдержать и расплакаться', exampleEn: 'Our car broke down on the highway.', exampleRu: 'Наша машина сломалась на шоссе.' },
    { phrase: 'break up', ru: 'расстаться; разойтись', exampleEn: 'They decided to break up after three years.', exampleRu: 'Они решили расстаться спустя три года.' },
    { phrase: 'break into', ru: 'вломиться; внезапно начать (смеяться, бежать)', exampleEn: 'She broke into a warm smile.', exampleRu: 'На её лице расцвела тёплая улыбка.' },
    { phrase: 'break out', ru: 'разразиться (о войне, пожаре); сбежать', exampleEn: 'A fire broke out in the old building.', exampleRu: 'В старом здании вспыхнул пожар.' },
  ],
  bring: [
    { phrase: 'bring up', ru: 'воспитывать; поднять тему в разговоре', exampleEn: 'She brought up an important question.', exampleRu: 'Она подняла важный вопрос.' },
    { phrase: 'bring about', ru: 'вызвать, повлечь за собой', exampleEn: 'The reform brought about major changes.', exampleRu: 'Реформа привела к большим переменам.' },
    { phrase: 'bring back', ru: 'вернуть; напомнить о прошлом', exampleEn: 'This song brings back childhood memories.', exampleRu: 'Эта песня навевает воспоминания о детстве.' },
    { phrase: 'bring out', ru: 'выпустить; подчеркнуть, проявить', exampleEn: 'The dress brings out the color of her eyes.', exampleRu: 'Это платье подчёркивает цвет её глаз.' },
  ],
  burn: [
    { phrase: 'burn out', ru: 'выгореть, перегореть', exampleEn: 'Working without rest can make you burn out.', exampleRu: 'Работа без отдыха может привести к выгоранию.' },
    { phrase: 'burn down', ru: 'сгореть дотла', exampleEn: 'The wooden barn burned down overnight.', exampleRu: 'Деревянный сарай сгорел дотла за ночь.' },
  ],
  call: [
    { phrase: 'call off', ru: 'отменить', exampleEn: 'They called off the picnic because of rain.', exampleRu: 'Они отменили пикник из-за дождя.' },
    { phrase: 'call back', ru: 'перезвонить', exampleEn: 'I will call you back in ten minutes.', exampleRu: 'Я перезвоню тебе через десять минут.' },
    { phrase: 'call on', ru: 'навестить; призвать', exampleEn: 'We called on our old teacher on Sunday.', exampleRu: 'В воскресенье мы навестили нашего старого учителя.' },
    { phrase: 'call out', ru: 'выкрикнуть; вызвать', exampleEn: 'Someone called out her name from the crowd.', exampleRu: 'Кто-то окликнул её по имени из толпы.' },
  ],
  carry: [
    { phrase: 'carry on', ru: 'продолжать', exampleEn: 'Please carry on with your story.', exampleRu: 'Пожалуйста, продолжай свой рассказ.' },
    { phrase: 'carry out', ru: 'выполнить, осуществить', exampleEn: 'The team carried out the experiment carefully.', exampleRu: 'Команда тщательно провела эксперимент.' },
    { phrase: 'carry away', ru: 'увлечься, потерять контроль над эмоциями', exampleEn: 'Do not get carried away by excitement.', exampleRu: 'Не увлекайся слишком сильно от волнения.' },
  ],
  catch: [
    { phrase: 'catch up', ru: 'догнать; наверстать; поболтать о новостях', exampleEn: 'Walk slower, I cannot catch up with you.', exampleRu: 'Иди медленнее, я не успеваю за тобой.' },
    { phrase: 'catch on', ru: 'стать популярным; понять, сообразить', exampleEn: 'The new fashion caught on very quickly.', exampleRu: 'Новая мода очень быстро прижилась.' },
  ],
  check: [
    { phrase: 'check in', ru: 'зарегистрироваться (в отеле, на рейс)', exampleEn: 'We checked in at the hotel at noon.', exampleRu: 'Мы заселились в отель в полдень.' },
    { phrase: 'check out', ru: 'выписаться из отеля; взглянуть, проверить', exampleEn: 'Check out this book, you will love it.', exampleRu: 'Взгляни на эту книгу, она тебе понравится.' },
    { phrase: 'check up on', ru: 'проведать, убедиться, что всё в порядке', exampleEn: 'She called to check up on her grandmother.', exampleRu: 'Она позвонила, чтобы узнать, как дела у бабушки.' },
  ],
  clear: [
    { phrase: 'clear up', ru: 'проясниться (о погоде); прояснить, уладить', exampleEn: 'The sky cleared up after the rain.', exampleRu: 'Небо прояснилось после дождя.' },
    { phrase: 'clear out', ru: 'расчистить, освободить', exampleEn: 'We spent Saturday clearing out the attic.', exampleRu: 'Мы провели субботу, разбирая чердак.' },
  ],
  come: [
    { phrase: 'come across', ru: 'случайно наткнуться, встретить', exampleEn: 'I came across an old letter in the drawer.', exampleRu: 'Я случайно наткнулся на старое письмо в ящике.' },
    { phrase: 'come up with', ru: 'придумать, предложить идею', exampleEn: 'She came up with a brilliant solution.', exampleRu: 'Она придумала блестящее решение.' },
    { phrase: 'come back', ru: 'возвращаться', exampleEn: 'He promised to come back before winter.', exampleRu: 'Он пообещал вернуться до зимы.' },
    { phrase: 'come in', ru: 'входить; войти в моду', exampleEn: 'Please come in and take a seat.', exampleRu: 'Пожалуйста, входите и присаживайтесь.' },
    { phrase: 'come out', ru: 'выйти (о книге, солнце); открыться', exampleEn: 'Her new novel comes out next month.', exampleRu: 'Её новый роман выходит в следующем месяце.' },
  ],
  count: [
    { phrase: 'count on', ru: 'рассчитывать на кого-либо', exampleEn: 'You can always count on me.', exampleRu: 'Ты всегда можешь на меня рассчитывать.' },
    { phrase: 'count out', ru: 'исключать; отсчитывать', exampleEn: 'She carefully counted out the coins.', exampleRu: 'Она бережно отсчитала монеты.' },
  ],
  cut: [
    { phrase: 'cut off', ru: 'отрезать; прервать (связь, речь)', exampleEn: 'The village was cut off by heavy snow.', exampleRu: 'Деревня оказалась отрезана сильным снегопадом.' },
    { phrase: 'cut down on', ru: 'сократить потребление чего-либо', exampleEn: 'He is trying to cut down on sugar.', exampleRu: 'Он старается сократить употребление сахара.' },
    { phrase: 'cut out', ru: 'вырезать; прекратить делать что-то', exampleEn: 'Cut out the noise and listen closely.', exampleRu: 'Прекратите шуметь и слушайте внимательно.' },
  ],
  do: [
    { phrase: 'do without', ru: 'обходиться без чего-либо', exampleEn: 'We will have to do without coffee today.', exampleRu: 'Сегодня нам придётся обойтись без кофе.' },
    { phrase: 'do over', ru: 'переделать заново', exampleEn: 'The essay had errors, so he did it over.', exampleRu: 'В эссе были ошибки, поэтому он переделал его.' },
    { phrase: 'do away with', ru: 'упразднить, избавиться от', exampleEn: 'The school did away with strict uniforms.', exampleRu: 'Школа отменила строгую форму.' },
  ],
  draw: [
    { phrase: 'draw up', ru: 'составить (документ, план); подъехать и остановиться', exampleEn: 'A carriage drew up outside the gate.', exampleRu: 'У ворот остановилась карета.' },
    { phrase: 'draw back', ru: 'отступить, отпрянуть', exampleEn: 'She drew back in surprise.', exampleRu: 'Она отпрянула от удивления.' },
    { phrase: 'draw out', ru: 'растягивать; разговорить', exampleEn: 'Do not draw out the farewell.', exampleRu: 'Не затягивай прощание.' },
  ],
  drop: [
    { phrase: 'drop by', ru: 'заглянуть, зайти в гости без предупреждения', exampleEn: 'Drop by whenever you are in town.', exampleRu: 'Заглядывай, когда будешь в городе.' },
    { phrase: 'drop off', ru: 'подвезти и высадить; задремать', exampleEn: 'He dropped off in his armchair.', exampleRu: 'Он задремал в своём кресле.' },
    { phrase: 'drop out', ru: 'выбыть, бросить (учёбу, соревнование)', exampleEn: 'She never thought of dropping out of college.', exampleRu: 'Она никогда не думала бросать колледж.' },
  ],
  end: [
    { phrase: 'end up', ru: 'в конечном счёте оказаться', exampleEn: 'We took a wrong turn and ended up by the sea.', exampleRu: 'Мы свернули не туда и в итоге оказались у моря.' },
  ],
  fall: [
    { phrase: 'fall apart', ru: 'разваливаться на части; расклеиться', exampleEn: 'The old binding was falling apart.', exampleRu: 'Старый переплёт разваливался на части.' },
    { phrase: 'fall out', ru: 'поссориться; выпасть', exampleEn: 'They fell out over a trivial matter.', exampleRu: 'Они поссорились из-за пустяка.' },
    { phrase: 'fall for', ru: 'влюбиться; попасться на уловку', exampleEn: 'He fell for her at first sight.', exampleRu: 'Он влюбился в неё с первого взгляда.' },
    { phrase: 'fall behind', ru: 'отстать', exampleEn: 'She fell behind with her reading.', exampleRu: 'Она отстала по чтению.' },
  ],
  figure: [
    { phrase: 'figure out', ru: 'разобраться, понять, вычислить', exampleEn: 'It took me a while to figure out the riddle.', exampleRu: 'Мне понадобилось время, чтобы разгадать загадку.' },
  ],
  fill: [
    { phrase: 'fill in', ru: 'заполнить (анкету); ввести в курс дела', exampleEn: 'Please fill in this short form.', exampleRu: 'Пожалуйста, заполните эту короткую анкету.' },
    { phrase: 'fill out', ru: 'заполнить полностью; пополнеть', exampleEn: 'He filled out the application carefully.', exampleRu: 'Он внимательно заполнил заявление.' },
  ],
  find: [
    { phrase: 'find out', ru: 'узнать, выяснить, обнаружить', exampleEn: 'We soon found out the truth.', exampleRu: 'Вскоре мы узнали правду.' },
  ],
  get: [
    { phrase: 'get up', ru: 'вставать (с постели)', exampleEn: 'She gets up early every morning.', exampleRu: 'Она встаёт рано каждое утро.' },
    { phrase: 'get along', ru: 'ладить с кем-либо', exampleEn: 'The two sisters get along wonderfully.', exampleRu: 'Две сестры прекрасно ладят.' },
    { phrase: 'get over', ru: 'преодолеть, оправиться от', exampleEn: 'It took months to get over the disappointment.', exampleRu: 'Потребовались месяцы, чтобы оправиться от разочарования.' },
    { phrase: 'get away', ru: 'сбежать, уйти; уехать на отдых', exampleEn: 'Let us get away to the countryside this weekend.', exampleRu: 'Давай уедем за город на эти выходные.' },
    { phrase: 'get rid of', ru: 'избавиться от', exampleEn: 'He could not get rid of the feeling.', exampleRu: 'Он не мог избавиться от этого чувства.' },
    { phrase: 'get through', ru: 'справиться, пройти через; дозвониться', exampleEn: 'I finally got through the entire chapter.', exampleRu: 'Я наконец дочитал всю главу до конца.' },
  ],
  give: [
    { phrase: 'give up', ru: 'сдаться; бросить (привычку)', exampleEn: 'Never give up on what matters to you.', exampleRu: 'Никогда не отказывайся от того, что тебе важно.' },
    { phrase: 'give away', ru: 'отдать даром; выдать (секрет)', exampleEn: 'Her eyes gave away her surprise.', exampleRu: 'Её глаза выдали удивление.' },
    { phrase: 'give in', ru: 'уступить, сдаться под давлением', exampleEn: 'After a long debate, he finally gave in.', exampleRu: 'После долгого спора он наконец уступил.' },
    { phrase: 'give back', ru: 'вернуть обратно', exampleEn: 'Please give back the book when you finish.', exampleRu: 'Пожалуйста, верни книгу, когда дочитаешь.' },
  ],
  go: [
    { phrase: 'go on', ru: 'продолжать; происходить', exampleEn: 'What is going on outside?', exampleRu: 'Что происходит снаружи?' },
    { phrase: 'go out', ru: 'выходить в свет; погаснуть (о свете, огне)', exampleEn: 'The candle suddenly went out.', exampleRu: 'Свеча внезапно погасла.' },
    { phrase: 'go through', ru: 'пережить, пройти через; просмотреть', exampleEn: 'She went through all her pockets looking for the key.', exampleRu: 'Она проверила все карманы в поисках ключа.' },
    { phrase: 'go back', ru: 'возвращаться', exampleEn: 'Let us go back to the beginning of the story.', exampleRu: 'Давайте вернёмся к началу рассказа.' },
    { phrase: 'go off', ru: 'зазвенеть (о будильнике); взорваться; испортиться', exampleEn: 'The alarm went off at six in the morning.', exampleRu: 'Будильник зазвенел в шесть утра.' },
    { phrase: 'go over', ru: 'повторить, тщательно проверить', exampleEn: 'Let us go over the details once more.', exampleRu: 'Давай ещё раз пройдёмся по деталям.' },
  ],
  grow: [
    { phrase: 'grow up', ru: 'вырастать, взрослеть', exampleEn: 'She grew up in a quiet coastal town.', exampleRu: 'Она выросла в тихом прибрежном городке.' },
    { phrase: 'grow out of', ru: 'вырасти из (одежды, привычки)', exampleEn: 'Children quickly grow out of their shoes.', exampleRu: 'Дети быстро вырастают из своей обуви.' },
    { phrase: 'grow apart', ru: 'отдалиться друг от друга', exampleEn: 'Over the years, the old friends grew apart.', exampleRu: 'С годами старые друзья отдалились друг от друга.' },
  ],
  hand: [
    { phrase: 'hand in', ru: 'сдать (работу, заявление)', exampleEn: 'Students must hand in their essays by Friday.', exampleRu: 'Студенты должны сдать эссе до пятницы.' },
    { phrase: 'hand out', ru: 'раздавать', exampleEn: 'Volunteers handed out warm blankets.', exampleRu: 'Волонтёры раздавали тёплые одеяла.' },
    { phrase: 'hand over', ru: 'передать, вручить', exampleEn: 'He handed over the keys with a smile.', exampleRu: 'Он передал ключи с улыбкой.' },
  ],
  hang: [
    { phrase: 'hang out', ru: 'проводить время, гулять с друзьями', exampleEn: 'They loved to hang out at the small café.', exampleRu: 'Они любили проводить время в маленьком кафе.' },
    { phrase: 'hang on', ru: 'подождать; крепко держаться', exampleEn: 'Hang on a second, I am coming!', exampleRu: 'Подожди секунду, я уже иду!' },
    { phrase: 'hang up', ru: 'повесить трубку; повесить (одежду)', exampleEn: 'She hung up her coat by the door.', exampleRu: 'Она повесила пальто у двери.' },
  ],
  hear: [
    { phrase: 'hear from', ru: 'получить весточку от кого-либо', exampleEn: 'I have not heard from him since autumn.', exampleRu: 'Я не получал от него вестей с осени.' },
    { phrase: 'hear of', ru: 'слышать о, знать о существовании', exampleEn: 'Have you ever heard of this poet?', exampleRu: 'Ты когда-нибудь слышал об этом поэте?' },
  ],
  hold: [
    { phrase: 'hold on', ru: 'подождать; держаться крепко', exampleEn: 'Hold on, let me check the page number.', exampleRu: 'Подожди, дай мне проверить номер страницы.' },
    { phrase: 'hold back', ru: 'сдерживать (слёзы, эмоции); удерживать', exampleEn: 'She tried hard to hold back her tears.', exampleRu: 'Она изо всех сил старалась сдержать слёзы.' },
    { phrase: 'hold up', ru: 'задержать; выдержать; ограбить', exampleEn: 'Traffic held us up for half an hour.', exampleRu: 'Пробка задержала нас на полчаса.' },
    { phrase: 'hold out', ru: 'протянуть (руку); продержаться', exampleEn: 'He held out his hand in greeting.', exampleRu: 'Он протянул руку в знак приветствия.' },
  ],
  keep: [
    { phrase: 'keep on', ru: 'продолжать делать что-либо', exampleEn: 'Keep on reading every day.', exampleRu: 'Продолжай читать каждый день.' },
    { phrase: 'keep up with', ru: 'не отставать, идти в ногу с', exampleEn: 'It is hard to keep up with all the news.', exampleRu: 'Трудно поспевать за всеми новостями.' },
    { phrase: 'keep away', ru: 'держаться подальше', exampleEn: 'Keep away from the edge of the cliff.', exampleRu: 'Держись подальше от края обрыва.' },
    { phrase: 'keep out', ru: 'не впускать; не входить', exampleEn: 'Heavy curtains kept out the cold draft.', exampleRu: 'Тяжёлые шторы не пропускали холодный сквозняк.' },
  ],
  knock: [
    { phrase: 'knock down', ru: 'сбить с ног; снести (здание)', exampleEn: 'The wind nearly knocked him down.', exampleRu: 'Ветер чуть не сбил его с ног.' },
    { phrase: 'knock out', ru: 'вырубить, нокаутировать; измотать', exampleEn: 'The long walk completely knocked me out.', exampleRu: 'Долгая прогулка полностью меня вымотала.' },
  ],
  lay: [
    { phrase: 'lay out', ru: 'разложить; спланировать; объяснить ясно', exampleEn: 'She laid out the silver combs on the table.', exampleRu: 'Она разложила серебряные гребни на столе.' },
    { phrase: 'lay off', ru: 'уволить (сократить); оставить в покое', exampleEn: 'The factory had to lay off fifty workers.', exampleRu: 'Заводу пришлось сократить пятьдесят рабочих.' },
    { phrase: 'lay down', ru: 'установить (правило); сложить (оружие)', exampleEn: 'The committee laid down clear guidelines.', exampleRu: 'Комитет установил чёткие правила.' },
  ],
  lead: [
    { phrase: 'lead to', ru: 'привести к чему-либо', exampleEn: 'Small daily habits lead to great progress.', exampleRu: 'Небольшие ежедневные привычки ведут к большому прогрессу.' },
    { phrase: 'lead on', ru: 'водить за нос, обнадеживать зря', exampleEn: 'She realized he had been leading her on.', exampleRu: 'Она поняла, что он водил её за нос.' },
  ],
  leave: [
    { phrase: 'leave out', ru: 'пропустить, не включить', exampleEn: 'Do not leave out any important details.', exampleRu: 'Не пропустите ни одной важной детали.' },
    { phrase: 'leave behind', ru: 'оставить позади, забыть', exampleEn: 'He left his umbrella behind on the train.', exampleRu: 'Он забыл зонт в поезде.' },
    { phrase: 'leave off', ru: 'остановиться, прерваться', exampleEn: 'Let us pick up where we left off yesterday.', exampleRu: 'Давай продолжим с того места, где остановились вчера.' },
  ],
  let: [
    { phrase: 'let down', ru: 'подвести, разочаровать', exampleEn: 'I promise I will not let you down.', exampleRu: 'Обещаю, я тебя не подведу.' },
    { phrase: 'let in', ru: 'впустить', exampleEn: 'Open the window to let in some fresh air.', exampleRu: 'Открой окно, чтобы впустить свежего воздуха.' },
    { phrase: 'let go', ru: 'отпустить', exampleEn: 'Sometimes you just have to let go of the past.', exampleRu: 'Иногда нужно просто отпустить прошлое.' },
    { phrase: 'let out', ru: 'выпустить; издать (вздох, крик)', exampleEn: 'She let out a soft sigh of relief.', exampleRu: 'Она тихо вздохнула с облегчением.' },
  ],
  lie: [
    { phrase: 'lie down', ru: 'прилечь отдохнуть', exampleEn: 'I need to lie down for twenty minutes.', exampleRu: 'Мне нужно прилечь на двадцать минут.' },
    { phrase: 'lie ahead', ru: 'предстоять впереди', exampleEn: 'Many adventures still lie ahead of us.', exampleRu: 'Впереди нас ждёт ещё много приключений.' },
  ],
  live: [
    { phrase: 'live up to', ru: 'соответствовать (ожиданиям, репутации)', exampleEn: 'The book lived up to all my expectations.', exampleRu: 'Книга оправдала все мои ожидания.' },
    { phrase: 'live on', ru: 'жить на (средства); продолжать жить в памяти', exampleEn: 'His music will live on forever.', exampleRu: 'Его музыка будет жить вечно.' },
    { phrase: 'live through', ru: 'пережить (трудный период)', exampleEn: 'Her grandparents lived through hard times.', exampleRu: 'Её бабушка и дедушка пережили трудные времена.' },
  ],
  look: [
    { phrase: 'look for', ru: 'искать', exampleEn: 'She was looking for the perfect gift.', exampleRu: 'Она искала идеальный подарок.' },
    { phrase: 'look after', ru: 'присматривать, заботиться о', exampleEn: 'Could you look after my cat this week?', exampleRu: 'Не мог бы ты присмотреть за моей кошкой на этой неделе?' },
    { phrase: 'look forward to', ru: 'с нетерпением ждать', exampleEn: 'I look forward to seeing you soon.', exampleRu: 'С нетерпением жду скорой встречи с тобой.' },
    { phrase: 'look up', ru: 'искать слово в словаре / справочнике; поднять взгляд', exampleEn: 'Look up any unfamiliar word in the dictionary.', exampleRu: 'Посмотри любое незнакомое слово в словаре.' },
    { phrase: 'look out', ru: 'остерегаться, быть начеку; выглядывать', exampleEn: 'Look out! The steps are slippery.', exampleRu: 'Осторожно! Ступеньки скользкие.' },
    { phrase: 'look into', ru: 'изучить, расследовать', exampleEn: 'We will look into this matter right away.', exampleRu: 'Мы немедленно изучим этот вопрос.' },
  ],
  make: [
    { phrase: 'make up', ru: 'придумать; помириться; составлять; краситься', exampleEn: 'They argued, then quickly made up.', exampleRu: 'Они поспорили, но быстро помирились.' },
    { phrase: 'make out', ru: 'разглядеть, разобрать, понять', exampleEn: 'I could barely make out the writing in the dim light.', exampleRu: 'Я едва мог разобрать надпись в тусклом свете.' },
    { phrase: 'make up for', ru: 'компенсировать, загладить', exampleEn: 'He worked extra hours to make up for lost time.', exampleRu: 'Он работал сверхурочно, чтобы наверстать упущенное время.' },
    { phrase: 'make for', ru: 'направляться к; способствовать', exampleEn: 'We made for the shelter as the rain began.', exampleRu: 'Мы направились к укрытию, когда начался дождь.' },
  ],
  move: [
    { phrase: 'move on', ru: 'двигаться дальше, перейти к следующему', exampleEn: 'It is time to move on to the next chapter.', exampleRu: 'Пора переходить к следующей главе.' },
    { phrase: 'move in', ru: 'въехать (в дом, квартиру)', exampleEn: 'Our new neighbors moved in yesterday.', exampleRu: 'Наши новые соседи въехали вчера.' },
    { phrase: 'move out', ru: 'съехать, выехать', exampleEn: 'They packed their boxes and moved out.', exampleRu: 'Они собрали коробки и съехали.' },
  ],
  open: [
    { phrase: 'open up', ru: 'раскрыться, стать откровенным; открыться', exampleEn: 'Over tea, he slowly began to open up.', exampleRu: 'За чаем он постепенно начал открываться.' },
  ],
  pass: [
    { phrase: 'pass away', ru: 'скончаться, уйти из жизни', exampleEn: 'The old watchmaker passed away peacefully.', exampleRu: 'Старый часовщик мирно скончался.' },
    { phrase: 'pass out', ru: 'потерять сознание; раздать', exampleEn: 'It was so hot that he almost passed out.', exampleRu: 'Было так жарко, что он чуть не упал в обморок.' },
    { phrase: 'pass by', ru: 'проходить мимо', exampleEn: 'Years passed by without a single letter.', exampleRu: 'Годы проходили мимо без единого письма.' },
    { phrase: 'pass on', ru: 'передать дальше; отказаться', exampleEn: 'Please pass on my warm regards to your family.', exampleRu: 'Пожалуйста, передай мой тёплый привет своей семье.' },
  ],
  pay: [
    { phrase: 'pay back', ru: 'вернуть долг; отплатить', exampleEn: 'I will pay you back next Monday.', exampleRu: 'Я верну тебе долг в следующий понедельник.' },
    { phrase: 'pay off', ru: 'окупиться, принести плоды; полностью выплатить', exampleEn: 'All her patience finally paid off.', exampleRu: 'Всё её терпение наконец окупилось.' },
    { phrase: 'pay for', ru: 'заплатить за; поплатиться за', exampleEn: 'She paid twenty dollars for the chain.', exampleRu: 'Она заплатила двадцать долларов за цепочку.' },
  ],
  pick: [
    { phrase: 'pick up', ru: 'поднять; забрать; подхватить (язык, привычку)', exampleEn: 'He picked up a few phrases while reading.', exampleRu: 'Он выучил несколько фраз во время чтения.' },
    { phrase: 'pick out', ru: 'выбрать, отобрать; различить', exampleEn: 'She picked out the brightest red rose.', exampleRu: 'Она выбрала самую яркую красную розу.' },
    { phrase: 'pick on', ru: 'придираться, дразнить', exampleEn: 'Why do you always pick on him?', exampleRu: 'Почему ты всегда к нему придираешься?' },
  ],
  point: [
    { phrase: 'point out', ru: 'указать, обратить внимание', exampleEn: 'She pointed out a clever detail in the text.', exampleRu: 'Она указала на тонкую деталь в тексте.' },
    { phrase: 'point at', ru: 'показывать пальцем на', exampleEn: 'He pointed at the portrait on the wall.', exampleRu: 'Он указал на портрет на стене.' },
  ],
  pull: [
    { phrase: 'pull off', ru: 'успешно провернуть трудное дело; съехать на обочину', exampleEn: 'Nobody thought they could pull it off, yet they did.', exampleRu: 'Никто не верил, что у них получится, но они справились.' },
    { phrase: 'pull out', ru: 'вытащить; выйти из (проекта); отъехать', exampleEn: 'He pulled out a worn pocket watch.', exampleRu: 'Он вытащил потёртые карманные часы.' },
    { phrase: 'pull over', ru: 'припарковаться у обочины', exampleEn: 'Let us pull over and enjoy the view.', exampleRu: 'Давай остановимся у обочины и полюбуемся видом.' },
    { phrase: 'pull through', ru: 'выкарабкаться, справиться с болезнью/кризисом', exampleEn: 'With care and rest, she will pull through.', exampleRu: 'С заботой и отдыхом она поправится.' },
  ],
  push: [
    { phrase: 'push on', ru: 'продолжать путь, несмотря на усталость', exampleEn: 'Even as dusk fell, the travelers pushed on.', exampleRu: 'Даже с наступлением сумерек путники шли дальше.' },
    { phrase: 'push away', ru: 'оттолкнуть, отстранить', exampleEn: 'He gently pushed away the plate.', exampleRu: 'Он мягко отодвинул тарелку.' },
    { phrase: 'push through', ru: 'протолкнуть, довести до конца', exampleEn: 'They pushed through the final reforms.', exampleRu: 'Они довели до конца последние реформы.' },
  ],
  put: [
    { phrase: 'put off', ru: 'откладывать на потом; оттолкнуть', exampleEn: 'Do not put off until tomorrow what you can do today.', exampleRu: 'Не откладывай на завтра то, что можно сделать сегодня.' },
    { phrase: 'put on', ru: 'надеть (одежду); включить; прибавить', exampleEn: 'She put on her brown jacket and hat.', exampleRu: 'Она надела свой коричневый жакет и шляпку.' },
    { phrase: 'put out', ru: 'потушить (огонь, свет); доставить неудобство', exampleEn: 'He put out the lamp before going to sleep.', exampleRu: 'Он погасил лампу перед сном.' },
    { phrase: 'put up with', ru: 'мириться с, терпеть', exampleEn: 'I cannot put up with this noise any longer.', exampleRu: 'Я больше не могу терпеть этот шум.' },
    { phrase: 'put away', ru: 'убрать на место; отложить', exampleEn: 'She carefully put away her combs.', exampleRu: 'Она бережно убрала свои гребни.' },
  ],
  read: [
    { phrase: 'read out', ru: 'прочитать вслух', exampleEn: 'He read out the letter to the whole room.', exampleRu: 'Он прочитал письмо вслух всей комнате.' },
    { phrase: 'read through', ru: 'прочитать от начала до конца', exampleEn: 'Read through the page carefully.', exampleRu: 'Внимательно прочитай всю страницу.' },
  ],
  ring: [
    { phrase: 'ring up', ru: 'позвонить по телефону; пробить на кассе', exampleEn: 'Ring me up as soon as you arrive.', exampleRu: 'Позвони мне, как только приедешь.' },
    { phrase: 'ring out', ru: 'раздаться, прозвенеть громко', exampleEn: 'Church bells rang out across the valley.', exampleRu: 'Церковные колокола зазвенели над долиной.' },
  ],
  run: [
    { phrase: 'run out of', ru: 'исчерпать запас, закончиться', exampleEn: 'We ran out of tea this morning.', exampleRu: 'У нас сегодня утром закончился чай.' },
    { phrase: 'run into', ru: 'случайно встретить; столкнуться с (проблемой)', exampleEn: 'I ran into an old classmate on the street.', exampleRu: 'Я случайно встретил старого одноклассника на улице.' },
    { phrase: 'run away', ru: 'убежать, сбежать', exampleEn: 'The frightened rabbit ran away into the bushes.', exampleRu: 'Испуганный кролик убежал в кусты.' },
    { phrase: 'run over', ru: 'переехать; быстро пробежаться глазами', exampleEn: 'Let me run over my notes before the talk.', exampleRu: 'Дай мне быстро пробежать глазами заметки перед выступлением.' },
  ],
  see: [
    { phrase: 'see off', ru: 'проводить (в дорогу)', exampleEn: 'The whole family came to the station to see him off.', exampleRu: 'Вся семья пришла на вокзал проводить его.' },
    { phrase: 'see through', ru: 'видеть насквозь; довести до конца', exampleEn: 'She saw right through his polite excuse.', exampleRu: 'Она сразу раскусила его вежливую отговорку.' },
    { phrase: 'see to', ru: 'позаботиться о, проследить за', exampleEn: 'Do not worry, I will see to everything.', exampleRu: 'Не волнуйся, я обо всём позабочусь.' },
  ],
  send: [
    { phrase: 'send for', ru: 'послать за (врачом, помощью)', exampleEn: 'They immediately sent for the doctor.', exampleRu: 'Они немедленно послали за врачом.' },
    { phrase: 'send off', ru: 'отправить (посылку, письмо); проводить', exampleEn: 'She sent off the parcel before noon.', exampleRu: 'Она отправила посылку до полудня.' },
    { phrase: 'send back', ru: 'отправить обратно, вернуть', exampleEn: 'If the coat does not fit, send it back.', exampleRu: 'Если пальто не подойдёт, отправь его обратно.' },
  ],
  set: [
    { phrase: 'set up', ru: 'организовать, настроить, основать', exampleEn: 'They set up a cozy reading corner by the window.', exampleRu: 'Они обустроили уютный уголок для чтения у окна.' },
    { phrase: 'set off', ru: 'отправиться в путь; вызвать (реакцию)', exampleEn: 'We set off at dawn while the air was cool.', exampleRu: 'Мы отправились на рассвете, пока воздух был прохладным.' },
    { phrase: 'set out', ru: 'отправиться; поставить цель; изложить', exampleEn: 'She set out to find a red rose.', exampleRu: 'Она отправилась на поиски красной розы.' },
    { phrase: 'set aside', ru: 'отложить в сторону (время, деньги)', exampleEn: 'Try to set aside twenty minutes a day for reading.', exampleRu: 'Постарайся выделять двадцать минут в день на чтение.' },
  ],
  settle: [
    { phrase: 'settle down', ru: 'успокоиться; остепениться; удобно устроиться', exampleEn: 'He settled down in the armchair with a novel.', exampleRu: 'Он удобно устроился в кресле с романом.' },
    { phrase: 'settle for', ru: 'согласиться на меньшее', exampleEn: 'Do not settle for anything less than your best.', exampleRu: 'Не соглашайся на меньшее, чем твой максимум.' },
  ],
  show: [
    { phrase: 'show up', ru: 'появиться, прийти', exampleEn: 'He showed up ten minutes early.', exampleRu: 'Он пришёл на десять минут раньше.' },
    { phrase: 'show off', ru: 'хвастаться, красоваться', exampleEn: 'She proudly showed off her new watch chain.', exampleRu: 'Она с гордостью похвасталась новой цепочкой для часов.' },
    { phrase: 'show around', ru: 'провести экскурсию, показать место', exampleEn: 'Let me show you around the library.', exampleRu: 'Позволь мне провести тебе экскурсию по библиотеке.' },
  ],
  shut: [
    { phrase: 'shut down', ru: 'закрыть (предприятие); выключить (компьютер)', exampleEn: 'The old shop shut down last winter.', exampleRu: 'Старая лавка закрылась прошлой зимой.' },
    { phrase: 'shut up', ru: 'замолчать (разг.); запереть', exampleEn: 'Shut up the windows before the storm arrives.', exampleRu: 'Закрой окна до начала бури.' },
    { phrase: 'shut out', ru: 'не впускать, отгородиться от', exampleEn: 'She closed her eyes to shut out the noise.', exampleRu: 'Она закрыла глаза, чтобы отгородиться от шума.' },
  ],
  sign: [
    { phrase: 'sign up', ru: 'записаться, зарегистрироваться', exampleEn: 'He signed up for an evening literature course.', exampleRu: 'Он записался на вечерний курс по литературе.' },
    { phrase: 'sign in', ru: 'войти в систему, отметиться', exampleEn: 'Visitors must sign in at the front desk.', exampleRu: 'Посетители должны отметиться на стойке регистрации.' },
  ],
  sit: [
    { phrase: 'sit down', ru: 'сесть, присесть', exampleEn: 'Please sit down and rest for a while.', exampleRu: 'Пожалуйста, присаживайся и немного отдохни.' },
    { phrase: 'sit back', ru: 'откинуться назад, расслабиться', exampleEn: 'Sit back and enjoy the story.', exampleRu: 'Откинься назад и наслаждайся историей.' },
    { phrase: 'sit up', ru: 'выпрямиться; не ложиться спать допоздна', exampleEn: 'She sat up late finishing the final chapters.', exampleRu: 'Она засиделась допоздна, дочитывая последние главы.' },
  ],
  sleep: [
    { phrase: 'sleep in', ru: 'поспать подольше, выспаться', exampleEn: 'On Sundays I love to sleep in.', exampleRu: 'По воскресеньям я люблю поспать подольше.' },
    { phrase: 'sleep on it', ru: 'переспать с мыслью, отложить решение до утра', exampleEn: 'Do not rush — sleep on it and decide tomorrow.', exampleRu: 'Не спеши — утро вечера мудренее, решишь завтра.' },
  ],
  sort: [
    { phrase: 'sort out', ru: 'разобрать, уладить, привести в порядок', exampleEn: 'We will sort out all the details tomorrow.', exampleRu: 'Завтра мы уладим все детали.' },
  ],
  speak: [
    { phrase: 'speak up', ru: 'говорить громче; открыто высказаться', exampleEn: 'Could you speak up a little? I can barely hear you.', exampleRu: 'Не мог бы ты говорить чуть громче? Я тебя едва слышу.' },
    { phrase: 'speak out', ru: 'открыто выступать в защиту или против', exampleEn: 'She spoke out bravely against injustice.', exampleRu: 'Она смело выступила против несправедливости.' },
  ],
  stand: [
    { phrase: 'stand up', ru: 'встать на ноги', exampleEn: 'Everyone stood up to applaud.', exampleRu: 'Все встали, чтобы поаплодировать.' },
    { phrase: 'stand out', ru: 'выделяться, бросаться в глаза', exampleEn: 'Her red coat stood out against the white snow.', exampleRu: 'Её красное пальто выделялось на фоне белого снега.' },
    { phrase: 'stand for', ru: 'означать (об аббревиатуре); отстаивать; терпеть', exampleEn: 'What does this Latin motto stand for?', exampleRu: 'Что означает этот латинский девиз?' },
    { phrase: 'stand by', ru: 'поддерживать; быть наготове; стоять в стороне', exampleEn: 'True friends stand by you in tough moments.', exampleRu: 'Настоящие друзья поддерживают тебя в трудные минуты.' },
  ],
  start: [
    { phrase: 'start out', ru: 'начинать путь или карьеру', exampleEn: 'He started out as a humble apprentice.', exampleRu: 'Он начинал как скромный подмастерье.' },
    { phrase: 'start over', ru: 'начать всё сначала', exampleEn: 'If a page gets messy, just start over.', exampleRu: 'Если страница не удалась, просто начни заново.' },
  ],
  stay: [
    { phrase: 'stay up', ru: 'не ложиться спать', exampleEn: 'I stayed up until midnight reading.', exampleRu: 'Я не ложился до полуночи, читая.' },
    { phrase: 'stay away', ru: 'держаться в стороне, избегать', exampleEn: 'Stay away from rumor and gossip.', exampleRu: 'Держись подальше от слухов и сплетен.' },
    { phrase: 'stay in', ru: 'остаться дома', exampleEn: 'It is raining, so let us stay in tonight.', exampleRu: 'Идёт дождь, давай сегодня останемся дома.' },
  ],
  step: [
    { phrase: 'step down', ru: 'уйти в отставку, сложить полномочия', exampleEn: 'The director decided to step down this spring.', exampleRu: 'Директор решил уйти в отставку этой весной.' },
    { phrase: 'step up', ru: 'усилить, ускорить; выйти вперёд', exampleEn: 'We need to step up our efforts.', exampleRu: 'Нам нужно усилить наши старания.' },
    { phrase: 'step in', ru: 'вмешаться, прийти на помощь', exampleEn: 'A wise neighbor stepped in to help.', exampleRu: 'Мудрый сосед вмешался, чтобы помочь.' },
  ],
  stick: [
    { phrase: 'stick to', ru: 'придерживаться (плана, правила)', exampleEn: 'Stick to the habit and you will see results.', exampleRu: 'Придерживайся привычки, и увидишь результат.' },
    { phrase: 'stick out', ru: 'торчать, выделяться', exampleEn: 'A ribbon stuck out between the pages.', exampleRu: 'Между страницами торчала ленточка.' },
    { phrase: 'stick around', ru: 'остаться поблизости, подождать', exampleEn: 'Stick around for a cup of tea.', exampleRu: 'Задержись на чашку чая.' },
  ],
  stop: [
    { phrase: 'stop by', ru: 'зайти ненадолго, заглянуть', exampleEn: 'She stopped by the bookshop on her way home.', exampleRu: 'Она заглянула в книжный по дороге домой.' },
    { phrase: 'stop over', ru: 'сделать короткую остановку в пути', exampleEn: 'We stopped over in Vienna for two nights.', exampleRu: 'Мы сделали остановку в Вене на две ночи.' },
  ],
  take: [
    { phrase: 'take off', ru: 'снять (одежду); взлететь (о самолёте); резко пойти в гору', exampleEn: 'Take off your coat and warm up by the fire.', exampleRu: 'Сними пальто и погрейся у камина.' },
    { phrase: 'take up', ru: 'заняться (хобби); занять (время, место)', exampleEn: 'She took up watercolor painting last year.', exampleRu: 'В прошлом году она занялась акварельной живописью.' },
    { phrase: 'take care of', ru: 'заботиться о, позаботиться', exampleEn: 'Take care of yourself this winter.', exampleRu: 'Береги себя этой зимой.' },
    { phrase: 'take over', ru: 'взять под контроль, сменить кого-то', exampleEn: 'His daughter took over the family bakery.', exampleRu: 'Его дочь возглавила семейную пекарню.' },
    { phrase: 'take back', ru: 'взять назад (слова, вещь)', exampleEn: 'I take back what I said earlier.', exampleRu: 'Я беру назад то, что сказал ранее.' },
    { phrase: 'take in', ru: 'усвоить, осмыслить; приютить; ушить (одежду)', exampleEn: 'She paused to take in the beauty of the garden.', exampleRu: 'Она остановилась, чтобы впитать красоту сада.' },
  ],
  talk: [
    { phrase: 'talk over', ru: 'обстоятельно обсудить', exampleEn: 'Let us talk it over tonight.', exampleRu: 'Давай обсудим это сегодня вечером.' },
    { phrase: 'talk into', ru: 'уговорить на что-либо', exampleEn: 'She talked him into coming to the concert.', exampleRu: 'Она уговорила его пойти на концерт.' },
    { phrase: 'talk out of', ru: 'отговорить от чего-либо', exampleEn: 'Nobody could talk her out of the journey.', exampleRu: 'Никто не смог отговорить её от путешествия.' },
  ],
  tear: [
    { phrase: 'tear up', ru: 'порвать на клочки; прослезиться', exampleEn: 'He tore up the rough draft and began again.', exampleRu: 'Он порвал черновик и начал заново.' },
    { phrase: 'tear down', ru: 'снести (здание), сорвать', exampleEn: 'The old stone wall was torn down.', exampleRu: 'Старую каменную стену снесли.' },
  ],
  tell: [
    { phrase: 'tell apart', ru: 'различать (двух похожих)', exampleEn: 'It is hard to tell the twins apart.', exampleRu: 'Близнецов трудно отличить друг от друга.' },
    { phrase: 'tell off', ru: 'отчитать, сделать выговор', exampleEn: 'The librarian told them off for whispering loudly.', exampleRu: 'Библиотекарь отчитала их за громкий шёпот.' },
  ],
  think: [
    { phrase: 'think over', ru: 'хорошенько обдумать', exampleEn: 'Take a day to think over my offer.', exampleRu: 'Возьми день, чтобы обдумать моё предложение.' },
    { phrase: 'think up', ru: 'выдумать, изобрести', exampleEn: 'She quickly thought up a clever excuse.', exampleRu: 'Она быстро придумала хитроумную отговорку.' },
    { phrase: 'think back', ru: 'вспоминать прошлое', exampleEn: 'He often thinks back to that snowy evening.', exampleRu: 'Он часто вспоминает тот снежный вечер.' },
  ],
  throw: [
    { phrase: 'throw away', ru: 'выбросить; упустить (шанс)', exampleEn: 'Never throw away old letters.', exampleRu: 'Никогда не выбрасывай старые письма.' },
    { phrase: 'throw out', ru: 'выкинуть, выгнать; отвергнуть', exampleEn: 'They threw out the worn-out rugs.', exampleRu: 'Они выбросили протёртые ковры.' },
    { phrase: 'throw up', ru: 'вырвать (тошнить); внезапно подбросить, породить', exampleEn: 'The search threw up several unexpected clues.', exampleRu: 'Поиск неожиданно выдал несколько улик.' },
  ],
  try: [
    { phrase: 'try on', ru: 'примерить (одежду)', exampleEn: 'She tried on the velvet cloak in front of the mirror.', exampleRu: 'Она примерила бархатный плащ перед зеркалом.' },
    { phrase: 'try out', ru: 'испытать, опробовать', exampleEn: 'Let us try out this new reading mode.', exampleRu: 'Давай опробуем этот новый режим чтения.' },
  ],
  turn: [
    { phrase: 'turn on', ru: 'включить', exampleEn: 'Please turn on the reading lamp.', exampleRu: 'Пожалуйста, включи лампу для чтения.' },
    { phrase: 'turn off', ru: 'выключить', exampleEn: 'Remember to turn off the lights.', exampleRu: 'Не забудь выключить свет.' },
    { phrase: 'turn out', ru: 'оказаться; выключить; прийти (о публике)', exampleEn: 'Everything turned out better than we hoped.', exampleRu: 'Всё обернулось лучше, чем мы надеялись.' },
    { phrase: 'turn down', ru: 'отклонить (предложение); убавить (звук, свет)', exampleEn: 'He turned down the offer politely.', exampleRu: 'Он вежливо отклонил предложение.' },
    { phrase: 'turn up', ru: 'появиться, найтись; прибавить громкость', exampleEn: 'The missing key finally turned up under a cushion.', exampleRu: 'Пропавший ключ наконец нашёлся под подушкой.' },
    { phrase: 'turn into', ru: 'превратиться в', exampleEn: 'The caterpillar turned into a butterfly.', exampleRu: 'Гусеница превратилась в бабочку.' },
  ],
  wake: [
    { phrase: 'wake up', ru: 'проснуться; разбудить', exampleEn: 'She woke up to the sound of birds singing.', exampleRu: 'Она проснулась от пения птиц.' },
  ],
  walk: [
    { phrase: 'walk away', ru: 'уйти, отвернуться от проблемы', exampleEn: 'He walked away without another word.', exampleRu: 'Он ушёл, не сказав больше ни слова.' },
    { phrase: 'walk out', ru: 'демонстративно уйти; устроить забастовку', exampleEn: 'Several guests walked out halfway through.', exampleRu: 'Несколько гостей ушли на середине.' },
    { phrase: 'walk in', ru: 'войти внутрь', exampleEn: 'Just walk in, the door is unlocked.', exampleRu: 'Просто заходи, дверь не заперта.' },
  ],
  watch: [
    { phrase: 'watch out', ru: 'быть осторожным, беречься', exampleEn: 'Watch out for the low doorway!', exampleRu: 'Осторожнее, здесь низкий дверной проём!' },
    { phrase: 'watch over', ru: 'оберегать, присматривать за', exampleEn: 'A faithful dog watched over the house.', exampleRu: 'Верный пёс охранял дом.' },
  ],
  wear: [
    { phrase: 'wear out', ru: 'износить до дыр; измотать', exampleEn: 'His leather boots were completely worn out.', exampleRu: 'Его кожаные ботинки совсем износились.' },
    { phrase: 'wear off', ru: 'постепенно пройти, ослабнуть (об эффекте, чувстве)', exampleEn: 'The initial shock soon began to wear off.', exampleRu: 'Первоначальный шок вскоре начал проходить.' },
  ],
  wind: [
    { phrase: 'wind up', ru: 'завести (часы); в итоге оказаться; свернуть дело', exampleEn: 'He wound up his grandfather clock every Sunday.', exampleRu: 'Он заводил дедушкины часы каждое воскресенье.' },
    { phrase: 'wind down', ru: 'расслабиться после дня; постепенно сворачиваться', exampleEn: 'Reading a chapter helps me wind down before bed.', exampleRu: 'Чтение главы помогает мне расслабиться перед сном.' },
  ],
  work: [
    { phrase: 'work out', ru: 'тренироваться; найти решение; сложиться удачно', exampleEn: 'Do not worry, everything will work out.', exampleRu: 'Не волнуйся, всё наладится.' },
    { phrase: 'work on', ru: 'работать над чем-либо', exampleEn: 'She is working on her English pronunciation.', exampleRu: 'Она работает над своим английским произношением.' },
    { phrase: 'work up', ru: 'набраться (смелости), нагулять (аппетит)', exampleEn: 'He finally worked up the courage to speak.', exampleRu: 'Он наконец набрался смелости заговорить.' },
  ],
  write: [
    { phrase: 'write down', ru: 'записать (на бумаге, в словарь)', exampleEn: 'Write down new expressions while you read.', exampleRu: 'Записывай новые выражения во время чтения.' },
    { phrase: 'write back', ru: 'написать ответное письмо', exampleEn: 'She wrote back the very same evening.', exampleRu: 'Она написала ответ в тот же вечер.' },
    { phrase: 'write off', ru: 'списать со счетов, признать безнадёжным', exampleEn: 'Never write off a quiet student too early.', exampleRu: 'Никогда не списывай со счетов тихого ученика слишком рано.' },
  ],
};

export function getPhrasalVerbs(baseVerb) {
  const base = normalizeWord(baseVerb);
  if (!base) return [];
  return Object.prototype.hasOwnProperty.call(PHRASAL_VERBS_DB, base)
    ? PHRASAL_VERBS_DB[base].map((item) => ({ ...item }))
    : [];
}

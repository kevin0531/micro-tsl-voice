import type { GlossToken } from '@/types/sign';

// Look-alike handshape confusion maps between Digits and English Fingerspelling:
// e.g. O <-> 0 (circle), V <-> 2 (two fingers spread), W <-> 3/6, F <-> 9, I <-> 1
const DIGIT_TO_LETTER: Record<string, string> = {
  '0': 'O',
  '1': 'I',
  '2': 'V',
  '3': 'W',
  '6': 'W',
  '9': 'F',
};

const LETTER_TO_DIGIT: Record<string, string> = {
  O: '0',
  I: '1',
  L: '1',
  V: '2',
  W: '3',
  F: '9',
};

// Common English words recognized in fingerspelling (normalized lowercase/display)
const KNOWN_ENGLISH_WORDS: Record<string, string> = {
  LOVE: 'love',
  OK: 'OK',
  HI: 'hi',
  HELLO: 'hello',
  YES: 'yes',
  NO: 'no',
  HELP: 'help',
  SOS: 'SOS',
  WIFI: 'Wi-Fi',
  COFFEE: 'coffee',
  TEA: 'tea',
  WATER: 'water',
  FOOD: 'food',
  GOOD: 'good',
  BYE: 'bye',
  SORRY: 'sorry',
  THANK: 'thank',
  THANKS: 'thanks',
  PLEASE: 'please',
  HOME: 'home',
  WORK: 'work',
  MRT: 'MRT',
  BUS: 'bus',
  TAXI: 'taxi',
  TAIPEI: 'Taipei',
  TAIWAN: 'Taiwan',
  YOU: 'you',
  ME: 'me',
  NAME: 'name',
  TIME: 'time',
  OPEN: 'open',
  STOP: 'stop',
  GO: 'go',
  COME: 'come',
  EAT: 'eat',
  DRINK: 'drink',
};

// 1) Explicit idiomatic TSL compound overrides (where idiomatic Chinese differs from literal join)
const TSL_IDIOMATIC_COMPOUNDS: Record<string, string> = {
  // 無糖 (both Chinese order & TSL topic-comment order)
  '沒有+糖': '無糖',
  '不要+糖': '無糖',
  '沒+糖': '無糖',
  '不+糖': '無糖',
  '無+糖': '無糖',
  '糖+沒有': '無糖',
  '糖+不要': '無糖',
  '糖+沒': '無糖',
  '一點+糖': '微糖',
  '糖+一點': '微糖',
  '很多+糖': '全糖',
  '正常+糖': '全糖',
  // 去冰 / 微冰 / 正常冰
  '沒有+冰': '去冰',
  '不要+冰': '去冰',
  '沒+冰': '去冰',
  '不+冰': '去冰',
  '冰+沒有': '去冰',
  '冰+不要': '去冰',
  '沒有+冰塊': '去冰',
  '不要+冰塊': '去冰',
  '冰塊+沒有': '去冰',
  '冰塊+不要': '去冰',
  '一點+冰': '微冰',
  '冰+一點': '微冰',
  '正常+冰': '正常冰',
  // 不辣
  '沒有+辣': '不辣',
  '不要+辣': '不辣',
  '沒+辣': '不辣',
  '辣+沒有': '不辣',
  '辣+不要': '不辣',
  // Common everyday TSL negation & state idioms
  '沒有+問題': '沒問題',
  '問題+沒有': '沒問題',
  '沒有+關係': '沒關係',
  '關係+沒有': '沒關係',
  '沒有+空': '沒空',
  '空+沒有': '沒空',
  '沒有+時間': '沒時間',
  '時間+沒有': '沒時間',
  '沒有+錢': '沒錢',
  '錢+沒有': '沒錢',
  '沒有+辦法': '沒辦法',
  '沒有+意見': '沒意見',
  '沒有+人': '沒人',
  '沒有+事': '沒事',
  '懂+沒有': '不懂',
  '懂+不': '不懂',
  '知道+沒有': '不知道',
  '知道+不': '不知道',
  '會+沒有': '不會',
  '會+不': '不會',
  '舒服+不': '不舒服',
  '方便+不': '不方便',
  '一樣+不': '不一樣',
  '可以+不': '不可以',
};

// 2) Productive Chinese / TSL compound word families (automatic bidirectional merging)
const FLAVOR_AND_ADDON_TARGETS = new Set([
  '糖',
  '冰',
  '冰塊',
  '辣',
  '奶',
  '牛奶',
  '珍珠',
  '布丁',
  '椰果',
  '蛋',
  '蔥',
  '蒜',
  '香菜',
  '辣椒',
  '胡椒',
  '醬',
  '醋',
  '油',
  '鹽',
  '飯',
  '麵',
  '菜',
  '肉',
  '湯',
]);

const CHECKOUT_ITEM_TARGETS = new Set([
  '袋子',
  '塑膠袋',
  '提袋',
  '吸管',
  '餐具',
  '筷子',
  '湯匙',
  '發票',
  '載具',
  '統編',
  '收據',
  '紙巾',
  '衛生紙',
]);

const EXISTENCE_TARGETS = new Set([
  '糖',
  '冰',
  '辣',
  '空',
  '時間',
  '錢',
  '事',
  '問題',
  '關係',
  '位置',
  '座位',
  '位子',
  '網路',
  '電',
  '人',
  '車',
  '票',
  '興趣',
  '意思',
  '辦法',
  '需要',
  '感覺',
  '道理',
  '雨',
  '風',
]);

const DRINK_AND_FOOD_ITEMS = new Set([
  '水',
  '茶',
  '紅茶',
  '綠茶',
  '烏龍茶',
  '奶茶',
  '珍奶',
  '咖啡',
  '美式',
  '美式咖啡',
  '拿鐵',
  '牛奶',
  '豆漿',
  '果汁',
  '湯',
  '飯',
  '麵',
]);

const SIZE_MEASURE_TARGETS = new Set(['杯', '份', '碗', '盤', '盒', '包', '辣']);

const NEGABLE_PREDICATES = new Set([
  '好',
  '對',
  '行',
  '要',
  '會',
  '懂',
  '知道',
  '清楚',
  '確定',
  '客氣',
  '舒服',
  '方便',
  '一樣',
  '可以',
  '太',
  '夠',
  '甜',
  '鹹',
  '酸',
  '苦',
  '熱',
  '冷',
  '燙',
  '油',
  '貴',
  '遠',
  '急',
  '忙',
  '累',
  '痛',
  '餓',
  '渴',
  '開心',
  '喜歡',
  '滿意',
  '適合',
]);

const DEGREE_PREFIXES = new Set(['很', '太', '超', '好', '有點', '非常']);
const DEGREE_TARGETS = new Set([
  '好',
  '棒',
  '貴',
  '便宜',
  '甜',
  '鹹',
  '酸',
  '苦',
  '辣',
  '熱',
  '冷',
  '燙',
  '餓',
  '渴',
  '累',
  '痛',
  '忙',
  '快',
  '慢',
  '遠',
  '近',
  '大',
  '小',
  '多',
  '少',
  '重',
  '輕',
  '漂亮',
  '好看',
  '好吃',
  '好喝',
  '開心',
  '高興',
  '難過',
  '緊張',
  '擔心',
  '重要',
  '方便',
  '舒服',
  '清楚',
  '可愛',
  '感謝',
]);

export function matchTslCompoundPair(firstTerm: string, secondTerm: string): string | null {
  const a = firstTerm.trim();
  const b = secondTerm.trim();
  if (!a || !b) return null;

  // Tier 1: Exact idiomatic compound lookup (e.g. 沒有+糖 -> 無糖, 糖+沒有 -> 無糖)
  const idiomatic = TSL_IDIOMATIC_COMPOUNDS[`${a}+${b}`];
  if (idiomatic) return idiomatic;

  // Tier 2A: 有 / 沒 / 沒有 + Existence target (e.g. 有+糖 -> 有糖, 糖+有 -> 有糖, 有+空 -> 有空)
  if (a === '有' && EXISTENCE_TARGETS.has(b)) return `有${b}`;
  if (b === '有' && EXISTENCE_TARGETS.has(a)) return `有${a}`;
  if ((a === '沒' || a === '沒有') && EXISTENCE_TARGETS.has(b)) {
    return b.length === 1 ? `沒${b}` : `沒有${b}`;
  }
  if ((b === '沒' || b === '沒有') && EXISTENCE_TARGETS.has(a)) {
    return a.length === 1 ? `沒${a}` : `沒有${a}`;
  }

  // Tier 2B: Flavor / Add-on modifiers (有/要/不要/加/多/少/微/半/全/去/無 + 糖/冰/辣/蔥/香菜/珍珠...)
  const FLAVOR_MODS = new Set(['要', '不要', '加', '多', '少', '微', '半', '全', '去', '無']);
  if (FLAVOR_MODS.has(a) && FLAVOR_AND_ADDON_TARGETS.has(b)) return `${a}${b}`;
  if (
    (b === '不要' || b === '加' || b === '多' || b === '少' || b === '微' || b === '半' || b === '全') &&
    FLAVOR_AND_ADDON_TARGETS.has(a)
  ) {
    return `${b}${a}`;
  }

  // Tier 2C: Checkout / Takeout items (要/不要/有/沒有 + 袋子/吸管/發票/載具/餐具...)
  if ((a === '要' || a === '不要' || a === '有' || a === '沒有') && CHECKOUT_ITEM_TARGETS.has(b)) {
    return `${a}${b}`;
  }
  if ((b === '要' || b === '不要') && CHECKOUT_ITEM_TARGETS.has(a)) {
    return `${b}${a}`;
  }

  // Tier 2D: Size / Portion / Spice level (大/中/小 + 杯/份/碗/辣)
  if ((a === '大' || a === '中' || a === '小') && SIZE_MEASURE_TARGETS.has(b)) {
    return `${a}${b}`;
  }

  // Tier 2E: Temperature + Drink/Food (冰/熱/溫 + 咖啡/茶/水/奶茶... and TSL reversed 咖啡+冰 -> 冰咖啡)
  if ((a === '冰' || a === '熱' || a === '溫') && DRINK_AND_FOOD_ITEMS.has(b)) {
    return `${a}${b}`;
  }
  if ((b === '冰' || b === '熱' || b === '溫') && DRINK_AND_FOOD_ITEMS.has(a)) {
    return `${b}${a}`;
  }

  // Tier 2F: Negation 不 + Predicate (不+舒服 -> 不舒服, 不+甜 -> 不甜, 不+確定 -> 不確定)
  if (a === '不' && NEGABLE_PREDICATES.has(b)) return `不${b}`;

  // Tier 2G: Degree adverb + Adjective (很+好吃 -> 很好吃, 太+貴 -> 太貴, 超+棒 -> 超棒)
  if (DEGREE_PREFIXES.has(a) && DEGREE_TARGETS.has(b) && a !== b) {
    return `${a}${b}`;
  }

  return null;
}

function isSingleCharSymbol(term: string): boolean {
  return /^[A-Za-z0-9]$/.test(term.trim());
}

function isSingleLetter(term: string): boolean {
  return /^[A-Za-z]$/.test(term.trim());
}

function isSingleDigit(term: string): boolean {
  return /^[0-9]$/.test(term.trim());
}

function isShortAsciiFragment(term: string): boolean {
  // Single char or previously assembled pure-ASCII word/number that can absorb the next letter/digit
  return /^[A-Za-z0-9]{1,12}$/.test(term.trim());
}

export interface AssembledRun {
  assembled: string;
  kind: 'english' | 'digit';
  rawPieces: string[];
  correctedLookalikes: boolean;
}

/**
 * Resolves a run of single characters / fragments (e.g. ["L", "0", "2", "E"] or ["L", "O", "2", "E"]
 * or ["1", "O", "1"]) into a single clean English word or multi-digit number using context.
 */
export function resolveSymbolRun(rawPieces: string[]): AssembledRun {
  const chars = rawPieces.join('').toUpperCase().split('');
  let pureLetters = 0;
  let pureDigits = 0;
  let digitConvertibleToLetter = 0;
  let letterConvertibleToDigit = 0;

  for (const ch of chars) {
    if (isSingleLetter(ch)) {
      pureLetters += 1;
      if (LETTER_TO_DIGIT[ch]) letterConvertibleToDigit += 1;
    } else if (isSingleDigit(ch)) {
      pureDigits += 1;
      if (DIGIT_TO_LETTER[ch]) digitConvertibleToLetter += 1;
    }
  }

  // Decide whether this run is an English word or a Number:
  // 1) Try mapping look-alike digits -> letters first: if it matches a known English word (like L+0+2+E -> LOVE), ALWAYS prefer English!
  const asLetters = chars.map((ch) => DIGIT_TO_LETTER[ch] ?? ch).join('');
  const allValidLetters = /^[A-Z]+$/.test(asLetters);
  if (allValidLetters && KNOWN_ENGLISH_WORDS[asLetters]) {
    const corrected = asLetters !== chars.join('');
    return {
      assembled: KNOWN_ENGLISH_WORDS[asLetters],
      kind: 'english',
      rawPieces,
      correctedLookalikes: corrected,
    };
  }

  // 2) If there is at least one unambiguous English letter (not convertible to digit, e.g. L/E/H/A/T/N/R)
  //    or majority letters and every digit in the run is a look-alike letter (0/1/2/3/6/9), resolve as English word!
  const unambiguousLetters = chars.filter((ch) => isSingleLetter(ch) && !LETTER_TO_DIGIT[ch]).length;
  const unambiguousDigits = chars.filter((ch) => isSingleDigit(ch) && !DIGIT_TO_LETTER[ch]).length;

  if (
    allValidLetters &&
    (unambiguousLetters > 0 || (pureLetters > 0 && pureLetters >= pureDigits && digitConvertibleToLetter === pureDigits))
  ) {
    const corrected = asLetters !== chars.join('');
    // Preserve friendly lowercase for 3+ letter words (like "love"), uppercase for 2-letter acronyms (like "OK")
    const display =
      KNOWN_ENGLISH_WORDS[asLetters] ??
      (asLetters.length >= 3 ? asLetters.toLowerCase() : asLetters);
    return {
      assembled: display,
      kind: 'english',
      rawPieces,
      correctedLookalikes: corrected,
    };
  }

  // 3) Otherwise, if digits dominate (e.g. 1 + O + 1 -> 101, 2 + O + 2 + 6 -> 2026) and every letter is look-alike digit:
  const asDigits = chars.map((ch) => LETTER_TO_DIGIT[ch] ?? ch).join('');
  const allValidDigits = /^[0-9]+$/.test(asDigits);
  if (allValidDigits && (unambiguousDigits > 0 || (pureDigits > 0 && letterConvertibleToDigit === pureLetters))) {
    return {
      assembled: asDigits,
      kind: 'digit',
      rawPieces,
      correctedLookalikes: asDigits !== chars.join(''),
    };
  }

  // Fallback: direct concatenation
  return {
    assembled: rawPieces.join(''),
    kind: pureLetters >= pureDigits ? 'english' : 'digit',
    rawPieces,
    correctedLookalikes: false,
  };
}

/**
 * Automatically merges consecutive single-letter / single-digit / look-alike tokens in a GlossToken queue
 * into a single unified word or number token (e.g. ["L", "O", "2", "E"] -> ["love"], ["1", "O", "1"] -> ["101"]).
 */
export function assembleGlossQueue(queue: GlossToken[]): GlossToken[] {
  if (queue.length < 2) return queue;

  const result: GlossToken[] = [];
  let i = 0;

  while (i < queue.length) {
    const curr = queue[i];

    // 1) Check TSL semantic compound pair first (e.g. 沒有 + 糖 -> 無糖, 糖 + 沒有 -> 無糖, 不要 + 冰 -> 去冰)
    if (i + 1 < queue.length) {
      const nextTok = queue[i + 1];
      const compound = matchTslCompoundPair(curr.term, nextTok.term);
      if (compound) {
        const avgConf = Number(((curr.confidence + nextTok.confidence) / 2).toFixed(2));
        result.push({
          id: nextTok.id,
          term: compound,
          source: 'lexicon',
          confidence: avgConf,
          style: nextTok.style ?? curr.style,
          nmm: nextTok.nmm,
          topSynonyms: [
            { term: compound, netScore: 5.0 },
            { term: `${curr.term.trim()} ${nextTok.term.trim()}`, netScore: 2.0 },
          ],
        });
        i += 2;
        continue;
      }
    }

    const currIsFingerspell =
      curr.source === 'english' ||
      curr.source === 'digit' ||
      isSingleCharSymbol(curr.term);

    if (!currIsFingerspell || !isShortAsciiFragment(curr.term)) {
      result.push(curr);
      i += 1;
      continue;
    }

    // Collect contiguous run of single-char symbols or already-assembled English/digit fragments
    const runTokens: GlossToken[] = [curr];
    let j = i + 1;
    while (j < queue.length) {
      const next = queue[j];
      const nextIsFingerspell =
        next.source === 'english' ||
        next.source === 'digit' ||
        isSingleCharSymbol(next.term);
      if (!nextIsFingerspell || !isShortAsciiFragment(next.term)) break;
      // Only merge if at least one of the neighboring tokens is a single character (or both are fingerspell fragments)
      const prevTok = runTokens[runTokens.length - 1];
      if (!isSingleCharSymbol(prevTok.term) && !isSingleCharSymbol(next.term)) break;
      runTokens.push(next);
      j += 1;
    }

    if (runTokens.length === 1) {
      result.push(curr);
      i += 1;
      continue;
    }

    const rawPieces = runTokens.map((t) => t.term.trim());
    const assembled = resolveSymbolRun(rawPieces);
    const lastTok = runTokens[runTokens.length - 1];
    const avgConf =
      runTokens.reduce((sum, t) => sum + t.confidence, 0) / runTokens.length;

    const rawJoined = rawPieces.join('');
    const altList: Array<{ term: string; netScore: number }> = [
      { term: assembled.assembled, netScore: 5.0 },
    ];
    if (rawJoined.toLowerCase() !== assembled.assembled.toLowerCase()) {
      altList.push({ term: rawJoined, netScore: 2.0 });
    }

    result.push({
      id: lastTok.id,
      term: assembled.assembled,
      source: assembled.kind,
      confidence: Number(avgConf.toFixed(2)),
      nmm: lastTok.nmm,
      topSynonyms: altList,
    });

    i = j;
  }

  return result;
}

/**
 * Pure string array version for server-side / rule-based sentence composition.
 */
export function assembleRawTermList(terms: string[]): string[] {
  if (terms.length < 2) return terms;
  const out: string[] = [];
  let i = 0;

  while (i < terms.length) {
    if (i + 1 < terms.length) {
      const compound = matchTslCompoundPair(terms[i], terms[i + 1]);
      if (compound) {
        out.push(compound);
        i += 2;
        continue;
      }
    }
    if (!isSingleCharSymbol(terms[i])) {
      out.push(terms[i]);
      i += 1;
      continue;
    }
    const run: string[] = [terms[i]];
    let j = i + 1;
    while (j < terms.length && isSingleCharSymbol(terms[j])) {
      run.push(terms[j]);
      j += 1;
    }
    if (run.length === 1) {
      out.push(run[0]);
    } else {
      out.push(resolveSymbolRun(run).assembled);
    }
    i = j;
  }
  return out;
}

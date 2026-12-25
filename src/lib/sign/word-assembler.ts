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

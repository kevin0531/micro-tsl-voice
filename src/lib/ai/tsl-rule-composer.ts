import { assembleRawTermList } from '@/lib/sign/word-assembler';
import type { ComposeRequest, ComposeResponse, NmmToneTag } from '@/types/sign';

const EN_GLOSS_DICT: Record<string, string> = {
  我: 'I',
  你: 'you',
  好: 'good',
  love: 'love',
  LOVE: 'love',
  謝謝: 'thank you',
  感謝: 'thank you',
  多謝: 'thanks',
  吃飯: 'eat',
  用餐: 'have a meal',
  吃東西: 'eat something',
  喝水: 'drink water',
  飲水: 'drink water',
  口渴: 'am thirsty',
  請問: 'excuse me',
  不好意思: 'excuse me',
  詢問: 'ask',
  幫忙: 'help',
  協助: 'help',
  幫我: 'help me',
  對不起: 'sorry',
  抱歉: 'sorry',
  拍謝: 'sorry',
  等一下: 'wait a moment',
  愛你: 'love you',
  咖啡: 'coffee',
  冰咖啡: 'iced coffee',
  熱咖啡: 'hot coffee',
  美式咖啡: 'Americano',
  拿鐵: 'latte',
  茶: 'tea',
  奶茶: 'milk tea',
  無糖: 'sugar-free',
  有糖: 'with sugar',
  微糖: 'lightly sweetened',
  半糖: 'half sugar',
  少糖: 'less sugar',
  全糖: 'regular sugar',
  去冰: 'no ice',
  微冰: 'light ice',
  少冰: 'less ice',
  正常冰: 'regular ice',
  大杯: 'large',
  中杯: 'medium',
  小杯: 'small',
  不辣: 'not spicy',
  小辣: 'mildly spicy',
  中辣: 'medium spicy',
  大辣: 'extra spicy',
  不要香菜: 'no cilantro',
  不要蔥: 'no green onions',
  要袋子: 'need a bag',
  不要袋子: 'no bag needed',
  要載具: 'save receipt to barcode',
  沒問題: 'no problem',
  沒關係: "it's okay",
  有空: 'free / available',
  沒空: 'busy / not available',
  不舒服: 'not feeling well',
  '台北 101': 'Taipei 101',
};

function detectDominantTone(req: ComposeRequest): NmmToneTag {
  for (let i = req.glosses.length - 1; i >= 0; i -= 1) {
    const tag = req.glosses[i].nmm.toneTag;
    if (tag !== 'neutral') return tag;
  }
  const hasNeg = req.glosses.some((g) => g.nmm.headShake >= 0.48);
  if (hasNeg) return 'negation';
  const hasYn = req.glosses.some((g) => g.nmm.browRaise >= 0.52);
  if (hasYn) return 'question_yn';
  const hasWh = req.glosses.some((g) => g.nmm.browFurrow >= 0.5);
  if (hasWh) return 'question_wh';
  return 'neutral';
}

function smartJoinZh(tokens: string[]): string {
  let out = '';
  for (const tok of tokens) {
    if (!out) {
      out = tok;
      continue;
    }
    const prevLast = out[out.length - 1];
    const nextFirst = tok[0];
    const prevAscii = /[A-Za-z0-9]/.test(prevLast);
    const nextAscii = /[A-Za-z0-9]/.test(nextFirst);
    const prevHan = /\p{Script=Han}/u.test(prevLast);
    const nextHan = /\p{Script=Han}/u.test(nextFirst);

    if ((prevHan && nextAscii) || (prevAscii && nextHan) || (prevAscii && nextAscii)) {
      out += ` ${tok}`;
    } else {
      out += tok;
    }
  }
  return out;
}

function translateToEnglish(tokens: string[], tone: NmmToneTag): string {
  const mapped = tokens.map((t) => EN_GLOSS_DICT[t] ?? t);
  let base = mapped.join(' ').replace(/\s+/g, ' ').trim();
  if (!base) return '';

  // Natural conversational templates for common pairs
  const lower = base.toLowerCase();
  if (tone === 'question_yn') {
    if (lower.startsWith('you ')) {
      base = `Do ${base}?`;
    } else if (lower.startsWith('excuse me')) {
      base = `${base}, could you help?`;
    } else {
      base = `Would you like to ${base}?`;
    }
  } else if (tone === 'question_wh') {
    base = `Where / how about ${base}?`;
  } else if (tone === 'negation') {
    if (lower.startsWith('i ')) {
      base = `I don't ${base.slice(2)}.`;
    } else {
      base = `Not ${base}.`;
    }
  } else if (!/[.!?]$/.test(base)) {
    base = `${base}.`;
  }

  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function composeTslLocally(req: ComposeRequest): ComposeResponse {
  const rawTerms = req.glosses.map((g) => g.term.trim()).filter(Boolean);
  if (rawTerms.length === 0) {
    return {
      sentence: '請先比出或點選 1～5 個手語詞彙。',
      englishSentence: 'Please sign or pick 1 to 5 glosses first.',
      grammarNote: '尚未收到詞彙輸入。',
      alternatives: [],
      engine: 'local_tsl_rule',
      modelName: 'Local TSL Grammar Rules (0 token)',
      tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    };
  }

  const tone = detectDominantTone(req);
  // Automatically assemble look-alike letters/digits (e.g. ["L","0","2","E"] -> ["love"], ["1","O","1"] -> ["101"])
  const merged = assembleRawTermList(rawTerms);

  const joined = smartJoinZh(merged);
  let zhSentence = joined;
  let grammarNote = '依台灣手語詞序直接整理成日常台灣口語。';
  const alternatives: string[] = [];

  const hasGreeting = merged.includes('請問') || merged.includes('不好意思');
  const hasHelp = merged.includes('幫忙') || merged.includes('幫我') || merged.includes('協助');
  const hasThanks = merged.includes('謝謝') || merged.includes('感謝') || merged.includes('多謝');
  const hasNumber = merged.some((t) => /^\d+$/.test(t));

  if (tone === 'negation') {
    if (merged[0] === '我' || merged[0] === '你') {
      zhSentence = `${merged[0]}不要${smartJoinZh(merged.slice(1))}。`;
    } else {
      zhSentence = `不用${joined}，謝謝。`;
    }
    grammarNote = '偵測到「搖頭」非手控否定訊號（NMM），已將台灣手語否定語氣轉為自然中文否定句。';
    alternatives.push(`我沒有要${joined}。`, `先不用${joined}，沒關係。`);
  } else if (tone === 'question_yn') {
    if (merged.includes('吃飯') && merged.includes('你')) {
      zhSentence = '你吃飯了嗎？';
    } else if (hasGreeting) {
      const rest = merged.filter((m) => m !== '請問' && m !== '不好意思');
      zhSentence = rest.length > 0 ? `請問一下，${smartJoinZh(rest)}可以嗎？` : '請問一下？';
    } else if (hasNumber) {
      zhSentence = `請問是 ${joined} 嗎？`;
    } else {
      zhSentence = `${joined}嗎？`;
    }
    grammarNote = '偵測到「挑眉」非手控是非疑問訊號（NMM），依台灣手語語法在句尾加上疑問語氣「嗎？」。';
    alternatives.push(`請問${joined}了嗎？`, `方便問一下，${joined}嗎？`);
  } else if (tone === 'question_wh') {
    const rest = merged.filter((m) => m !== '請問');
    zhSentence = `請問 ${smartJoinZh(rest)} 在哪裡／怎麼走？`;
    grammarNote = '偵測到「皺眉」非手控疑問詞語氣（WH-Question NMM），已轉成詢問細節或方向的中文句。';
    alternatives.push(`不好意思，想請問關於 ${smartJoinZh(rest)}。`, `${smartJoinZh(rest)} 請問怎麼辦理？`);
  } else if (hasGreeting && hasHelp) {
    const rest = merged.filter((m) => !['請問', '不好意思', '幫忙', '幫我', '協助'].includes(m));
    zhSentence = rest.length > 0
      ? `不好意思，可以請你幫忙處理「${smartJoinZh(rest)}」嗎？`
      : '不好意思，請問可以幫我一個忙嗎？';
    grammarNote = '結合禮貌起頭詞與方向性動詞「幫忙」，組成台灣日常禮貌求助句。';
    alternatives.push('請問方便協助我一下嗎？謝謝！', '不好意思打擾了，需要你的幫忙。');
  } else if (hasThanks && merged.length === 1) {
    zhSentence = '非常謝謝你！';
    grammarNote = '搭配微笑／點頭非手控訊號，強化禮貌致意語氣。';
    alternatives.push('謝謝你的幫忙！', '真的非常感謝。');
  } else if (
    merged.some((m) =>
      [
        '無糖',
        '有糖',
        '微糖',
        '半糖',
        '少糖',
        '全糖',
        '去冰',
        '微冰',
        '少冰',
        '正常冰',
        '大杯',
        '中杯',
        '小杯',
        '不辣',
        '小辣',
        '中辣',
        '大辣',
        '不要香菜',
        '不要蔥',
      ].includes(m)
    ) &&
    merged.some((m) => /coffee|咖啡|茶|拿鐵|水|奶|喝|吃|麵|飯/i.test(m))
  ) {
    const modSet = new Set([
      '無糖',
      '有糖',
      '微糖',
      '半糖',
      '少糖',
      '全糖',
      '去冰',
      '微冰',
      '少冰',
      '正常冰',
      '大杯',
      '中杯',
      '小杯',
      '不辣',
      '小辣',
      '中辣',
      '大辣',
      '不要香菜',
      '不要蔥',
    ]);
    const modifiers = merged.filter((m) => modSet.has(m));
    const items = merged.filter((m) => !modSet.has(m) && m !== '我' && m !== '要');
    zhSentence = `你好，我要${modifiers.join('、')}${smartJoinZh(items)}，謝謝。`;
    grammarNote = '已自動合併台灣手語餐飲複合詞（如「有＋糖 → 有糖」、「沒有＋糖 → 無糖」），組成自然點餐口語。';
    alternatives.push(`請問可以做${modifiers.join('、')}的${smartJoinZh(items)}嗎？`, `${smartJoinZh(items)}，${modifiers.join('、')}，謝謝！`);
  } else if (hasNumber && merged.some((m) => /coffee|咖啡|喝水|吃飯/i.test(m))) {
    zhSentence = `你好，我要 ${joined}，謝謝。`;
    grammarNote = '偵測到數字與餐飲詞彙組合，轉為自然點餐口語並保留中英數間距。';
    alternatives.push(`請問可以給我 ${joined} 嗎？`, `麻煩幫我準備 ${joined}，謝謝！`);
  } else {
    zhSentence = `${joined}。`;
    if (tone === 'friendly') {
      zhSentence = `${joined}，謝謝！`;
      grammarNote = '偵測到「微笑／點頭」友善非手控語氣，已加上禮貌收尾。';
    }
    alternatives.push(`你好，我想表達：${joined}。`, `不好意思，${joined}。`);
  }

  const englishSentence = translateToEnglish(merged, tone);
  const finalPrimary =
    req.outputLanguage === 'en'
      ? englishSentence
      : req.outputLanguage === 'bilingual'
        ? `${zhSentence}\n${englishSentence}`
        : zhSentence;

  return {
    sentence: finalPrimary,
    englishSentence,
    grammarNote,
    alternatives,
    engine: 'local_tsl_rule',
    modelName: 'Local TSL Grammar Rules (0 token)',
    tokenUsage: {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    },
  };
}

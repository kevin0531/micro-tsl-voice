import { describe, expect, it } from 'vitest';
import {
  assembleGlossQueue,
  assembleRawTermList,
  resolveSymbolRun,
} from '@/lib/sign/word-assembler';
import type { GlossToken, NmmSummary } from '@/types/sign';

const neutralNmm: NmmSummary = {
  browRaise: 0.1,
  browFurrow: 0.05,
  smile: 0.2,
  mouthOpen: 0.1,
  headNod: 0.1,
  headShake: 0.05,
  toneTag: 'neutral',
};

function tok(term: string, source: GlossToken['source'] = 'lexicon'): GlossToken {
  return {
    id: `t-${term}-${Math.random()}`,
    term,
    source,
    confidence: 0.9,
    nmm: neutralNmm,
    topSynonyms: [],
  };
}

describe('Context-Aware Fingerspelling & Look-alike Word Assembler', () => {
  it('resolves look-alike O/0 and V/2 into "love" automatically', () => {
    expect(resolveSymbolRun(['L', '0', '2', 'E']).assembled).toBe('love');
    expect(resolveSymbolRun(['L', 'O', '2', 'E']).assembled).toBe('love');
    expect(resolveSymbolRun(['L', '0', 'V', 'E']).assembled).toBe('love');
    expect(resolveSymbolRun(['L', 'O', 'V', 'E']).assembled).toBe('love');
  });

  it('resolves look-alike O -> 0 inside numeric sequences like 101 and 2026', () => {
    expect(resolveSymbolRun(['1', 'O', '1']).assembled).toBe('101');
    expect(resolveSymbolRun(['2', 'O', '2', '6']).assembled).toBe('2026');
  });

  it('merges consecutive letter/digit fragments into one word chip inside GlossToken queue', () => {
    const queue = [tok('我', 'starter'), tok('L'), tok('0'), tok('2'), tok('E'), tok('你', 'starter')];
    const merged = assembleGlossQueue(queue);
    expect(merged.map((m) => m.term)).toEqual(['我', 'love', '你']);
    expect(merged[1].source).toBe('english');
    expect(merged[1].topSynonyms.some((s) => s.term === 'L02E')).toBe(true);
  });

  it('incrementally merges as each letter arrives one by one (L -> LO -> LO2 -> love)', () => {
    let q: GlossToken[] = [];
    q = assembleGlossQueue([...q, tok('L', 'english')]);
    q = assembleGlossQueue([...q, tok('0', 'digit')]);
    expect(q.map((t) => t.term)).toEqual(['LO']);
    q = assembleGlossQueue([...q, tok('2', 'digit')]);
    expect(q.map((t) => t.term)).toEqual(['lov']);
    q = assembleGlossQueue([...q, tok('E', 'english')]);
    expect(q.map((t) => t.term)).toEqual(['love']);
  });

  it('handles raw term list assembly cleanly', () => {
    expect(assembleRawTermList(['我', 'L', '0', '2', 'E', '你'])).toEqual(['我', 'love', '你']);
  });

  it('merges TSL compound pairs like 沒有 + 糖 -> 無糖, 有 + 糖 -> 有糖, and broader Chinese/TSL modifiers', () => {
    expect(assembleGlossQueue([tok('沒有'), tok('糖')]).map((t) => t.term)).toEqual(['無糖']);
    expect(assembleGlossQueue([tok('糖'), tok('沒有')]).map((t) => t.term)).toEqual(['無糖']);
    expect(assembleGlossQueue([tok('有'), tok('糖')]).map((t) => t.term)).toEqual(['有糖']);
    expect(assembleGlossQueue([tok('糖'), tok('有')]).map((t) => t.term)).toEqual(['有糖']);
    expect(assembleGlossQueue([tok('咖啡'), tok('冰'), tok('有'), tok('糖')]).map((t) => t.term)).toEqual([
      '冰咖啡',
      '有糖',
    ]);
    expect(assembleRawTermList(['大', '杯', '熱', '咖啡', '不要', '糖', '不要', '袋子'])).toEqual([
      '大杯',
      '熱咖啡',
      '無糖',
      '不要袋子',
    ]);
    expect(assembleRawTermList(['我', '不', '舒服', '很', '累'])).toEqual(['我', '不舒服', '很累']);
    // Does not over-merge normal subject + verb phrases
    expect(assembleRawTermList(['我', '吃飯'])).toEqual(['我', '吃飯']);
  });
});

import { describe, expect, it } from 'vitest';
import { composeTslLocally } from '@/lib/ai/tsl-rule-composer';
import type { NmmSummary } from '@/types/sign';

const neutralNmm: NmmSummary = {
  browRaise: 0.1,
  browFurrow: 0.05,
  smile: 0.2,
  mouthOpen: 0.1,
  headNod: 0.1,
  headShake: 0.05,
  toneTag: 'neutral',
};

describe('Local 0-Token Taiwan Sign Language Sentence Composer', () => {
  it('turns raised eyebrows NMM into a natural Taiwan Mandarin yes/no question', () => {
    const res = composeTslLocally({
      glosses: [
        { term: '你', nmm: neutralNmm },
        { term: '吃飯', nmm: { ...neutralNmm, browRaise: 0.72, toneTag: 'question_yn' } },
      ],
      outputLanguage: 'zh-TW',
    });

    expect(res.sentence).toBe('你吃飯了嗎？');
    expect(res.tokenUsage.totalTokens).toBe(0);
    expect(res.grammarNote).toContain('挑眉');
  });

  it('turns head shake NMM into a natural negation sentence', () => {
    const res = composeTslLocally({
      glosses: [
        { term: '我', nmm: neutralNmm },
        { term: '喝水', nmm: { ...neutralNmm, headShake: 0.65, toneTag: 'negation' } },
      ],
      outputLanguage: 'zh-TW',
    });

    expect(res.sentence).toContain('不要');
    expect(res.grammarNote).toContain('搖頭');
  });

  it('supports mixed Traditional Chinese, English, and consecutive digits with spacing', () => {
    const res = composeTslLocally({
      glosses: [
        { term: '2', nmm: neutralNmm },
        { term: 'Coffee', nmm: neutralNmm },
      ],
      outputLanguage: 'bilingual',
    });

    expect(res.sentence).toContain('2 Coffee');
    expect(res.englishSentence.toLowerCase()).toContain('coffee');
    expect(res.sentence.split('\n').length).toBe(2);
  });
});

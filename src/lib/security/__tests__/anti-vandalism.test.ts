import { afterEach, describe, expect, it } from 'vitest';
import {
  calculateTrustWeight,
  evaluateEntryConsensus,
  validateMotionSample,
  validateTermContent,
} from '@/lib/security/anti-vandalism';
import { getDb, listLexiconEntries, resetDbForTests } from '@/lib/db';
import { buildSyntheticMotion } from '@/lib/db/seed';

afterEach(() => {
  resetDbForTests();
  delete process.env.DATABASE_PATH;
});

describe('Anti-Vandalism & Live Top-Votes-First Ranking', () => {
  it('allows Traditional Chinese, English, and digits while blocking spam and XSS', () => {
    expect(validateTermContent('台北 101').ok).toBe(true);
    expect(validateTermContent('Wi-Fi / Coffee').ok).toBe(true);
    expect(validateTermContent('   ').ok).toBe(false);
    expect(validateTermContent('<script>alert(1)</script>').ok).toBe(false);
    expect(validateTermContent('哈哈哈哈哈哈哈').ok).toBe(false);
  });

  it('accepts both dynamic and static hand gestures while rejecting empty zero-hand noise', () => {
    const validSample = buildSyntheticMotion('ok-1', 'chin_forward', {
      browRaise: 0.1,
      browFurrow: 0,
      smile: 0.5,
      mouthOpen: 0.1,
      headNod: 0.3,
      headShake: 0,
      toneTag: 'friendly',
    });
    expect(validateMotionSample(validSample).ok).toBe(true);

    // Static custom hand gesture (same valid hand pose across frames) is now allowed in short/medium term!
    const staticPoseFrames = Array.from({ length: 10 }, (_, i) => ({
      ...validSample.frames[0],
      t: i / 9,
    }));
    expect(
      validateMotionSample({
        ...validSample,
        frameCount: 10,
        frames: staticPoseFrames,
      }).ok
    ).toBe(true);

    // Empty all-zero no-hand malicious noise sample is still rejected
    const emptyFrames = Array.from({ length: 12 }, (_, i) => ({
      ...validSample.frames[0],
      t: i / 11,
      hasLeftHand: false,
      hasRightHand: false,
      vec: Array(56).fill(0),
    }));
    expect(
      validateMotionSample({
        ...validSample,
        frameCount: 12,
        frames: emptyFrames,
      }).ok
    ).toBe(false);
  });

  it('prevents a single vandal from deleting a verified term and promotes only on multi-user consensus', () => {
    // Single vandal rejecting a verified entry cannot change its status
    const singleAttack = evaluateEntryConsensus({
      currentStatus: 'verified',
      weightedConfirm: 10,
      weightedReject: 1.0,
      uniqueConfirmVoters: 4,
      uniqueRejectVoters: 1,
    });
    expect(singleAttack.changed).toBe(false);
    expect(singleAttack.nextStatus).toBe('verified');

    // 3+ unique contributors rejecting >= 60% moves verified to disputed (locked, not erased)
    const realDispute = evaluateEntryConsensus({
      currentStatus: 'verified',
      weightedConfirm: 3.0,
      weightedReject: 6.5,
      uniqueConfirmVoters: 2,
      uniqueRejectVoters: 3,
    });
    expect(realDispute.changed).toBe(true);
    expect(realDispute.nextStatus).toBe('disputed');

    // Staging promotes to verified only when >= 3 unique voters and >= 75% approval & net >= 5
    const promoted = evaluateEntryConsensus({
      currentStatus: 'community_staging',
      weightedConfirm: 7.5,
      weightedReject: 1.0,
      uniqueConfirmVoters: 3,
      uniqueRejectVoters: 1,
    });
    expect(promoted.changed).toBe(true);
    expect(promoted.nextStatus).toBe('verified');

    expect(calculateTrustWeight(10, 'active')).toBe(1.0);
    expect(calculateTrustWeight(85, 'active')).toBe(1.5);
    expect(calculateTrustWeight(50, 'restricted')).toBe(0.3);
  });

  it('ranks lexicon entries and synonyms strictly by live highest weighted votes first', () => {
    process.env.DATABASE_PATH = ':memory:';
    const db = getDb();
    const initial = listLexiconEntries({ sort: 'top_votes' });

    // Highest netScore entry must be at index 0
    expect(initial.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < initial.length; i += 1) {
      expect(initial[i - 1].netScore).toBeGreaterThanOrEqual(initial[i].netScore);
    }

    // Synonyms inside each entry must also be sorted by highest netScore first
    for (const entry of initial) {
      for (let j = 1; j < entry.synonyms.length; j += 1) {
        expect(entry.synonyms[j - 1].netScore).toBeGreaterThanOrEqual(entry.synonyms[j].netScore);
      }
    }

    // Boost the last entry with high-trust votes and verify it immediately rises to #1!
    const lowest = initial[initial.length - 1];
    const now = new Date().toISOString();
    for (let k = 1; k <= 8; k += 1) {
      const cid = `boost-voter-${k}`;
      db.prepare(
        `INSERT INTO contributors (id, display_name, trust_score, trust_weight, status, created_at)
         VALUES (?, ?, 85, 3.0, 'active', ?)`
      ).run(cid, `志工 ${k}`, now);
      db.prepare(
        `INSERT INTO votes (target_type, target_id, contributor_id, vote_type, reason, weight_snapshot, created_at)
         VALUES ('entry', ?, ?, 'confirm', '高票測試', 3.0, ?)`
      ).run(lowest.id, cid, now);
    }

    const reranked = listLexiconEntries({ sort: 'top_votes' });
    expect(reranked[0].id).toBe(lowest.id);
  });
});

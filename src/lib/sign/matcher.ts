import type { MotionSample, NormalizedSignFrame, SpecialAction } from '@/types/sign';

export interface CandidateTemplate {
  id: string;
  term: string;
  source: 'slot' | 'lexicon';
  slotIndex?: number | null;
  lexiconEntryId?: number | null;
  specialAction?: SpecialAction | null;
  samples: MotionSample[];
  topSynonyms?: Array<{ synonymId?: number; term: string; netScore: number }>;
  priorityBoost?: number; // Personal recorded signs get priority over lexicon
}

export interface MatchResult {
  candidate: CandidateTemplate;
  distance: number;
  confidence: number; // 0..1
}

// Extract the 23-dim slice of whichever hand is active (right: 0..22, left: 23..45)
function getActiveHandSlice(f: NormalizedSignFrame): number[] | null {
  if (f.hasRightHand && !f.hasLeftHand) return f.vec.slice(0, 23);
  if (f.hasLeftHand && !f.hasRightHand) return f.vec.slice(23, 46);
  return null;
}

// Handedness-tolerant comparison for single-hand signs (fixes MediaPipe front-camera Left/Right flip)
function singleHandSliceDistance(a: number[], b: number[]): number {
  let weightedSq = 0;
  let weightSum = 0;

  for (let i = 0; i < 22; i += 1) {
    // 0..2 = wrist relative to shoulders (low weight so user can hold hand anywhere comfortable in frame)
    // 3..12 = 5 fingertips relative to wrist (strong handshape geometry)
    // 13..17 = 5 finger curls (strongest handshape cue separating TSL 5 / 6 / 7 / 8 cleanly!)
    // 18..20 = spread & orientation
    let w = 1.0;
    if (i < 3) {
      w = 0.1;
    } else if (i < 13) {
      w = 1.2;
    } else if (i < 18) {
      w = 3.6;
    } else {
      w = 1.5;
    }
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    weightedSq += w * diff * diff;
    weightSum += w;
  }

  return Math.sqrt(weightedSq / Math.max(1, weightSum));
}

function frameDistance(a: NormalizedSignFrame, b: NormalizedSignFrame): number {
  const len = Math.min(a.vec.length, b.vec.length);
  if (len === 0) return 10;

  // If both frames are single-handed, compare active hand slices directly regardless of Left/Right label
  const singleA = getActiveHandSlice(a);
  const singleB = getActiveHandSlice(b);
  if (singleA && singleB) {
    return singleHandSliceDistance(singleA, singleB);
  }

  let weightedSq = 0;
  let weightSum = 0;

  for (let i = 0; i < len; i += 1) {
    let w = 1.0;
    if (i < 3 || (i >= 23 && i < 26)) {
      w = 1.1; // Wrist relative to shoulder center
    } else if ((i >= 13 && i < 18) || (i >= 36 && i < 41)) {
      w = 2.2; // Finger curls (strong handshape cue)
    } else if (i < 46) {
      w = 1.35; // Fingertip positions & spread
    } else if (i < 52) {
      w = 0.25; // NMM tone (informs grammar, shouldn't block recognizing the same sign)
    } else {
      w = 0.15;
    }

    const diff = a.vec[i] - b.vec[i];
    weightedSq += w * diff * diff;
    weightSum += w;
  }

  return Math.sqrt(weightedSq / Math.max(1, weightSum));
}

export function computeDtwDistance(
  seqA: NormalizedSignFrame[],
  seqB: NormalizedSignFrame[],
  bandWidth = 5
): number {
  const n = seqA.length;
  const m = seqB.length;
  if (n === 0 || m === 0) return Number.POSITIVE_INFINITY;

  const band = Math.max(bandWidth, Math.abs(n - m));
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    Array(m + 1).fill(Number.POSITIVE_INFINITY)
  );
  dp[0][0] = 0;

  for (let i = 1; i <= n; i += 1) {
    const jStart = Math.max(1, i - band);
    const jEnd = Math.min(m, i + band);
    for (let j = jStart; j <= jEnd; j += 1) {
      const cost = frameDistance(seqA[i - 1], seqB[j - 1]);
      dp[i][j] = cost + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }

  return dp[n][m] / Math.max(n, m);
}

export function matchSignSequence(
  queryFrames: NormalizedSignFrame[],
  candidates: CandidateTemplate[],
  maxDistanceThreshold = 0.48
): MatchResult | null {
  if (queryFrames.length < 4 || candidates.length === 0) return null;

  let best: MatchResult | null = null;

  for (const candidate of candidates) {
    let bestSampleDist = Number.POSITIVE_INFINITY;
    for (const sample of candidate.samples) {
      if (!sample.frames || sample.frames.length < 4) continue;
      const d = computeDtwDistance(queryFrames, sample.frames);
      if (d < bestSampleDist) {
        bestSampleDist = d;
      }
    }

    if (!Number.isFinite(bestSampleDist)) continue;
    const adjustedDist = Math.max(0, bestSampleDist - (candidate.priorityBoost ?? 0));
    if (adjustedDist > maxDistanceThreshold) continue;

    const confidence = Number(
      Math.max(0.4, Math.min(0.99, 1 - adjustedDist / (maxDistanceThreshold * 1.45))).toFixed(2)
    );

    if (!best || adjustedDist < best.distance) {
      best = {
        candidate,
        distance: Number(adjustedDist.toFixed(4)),
        confidence,
      };
    }
  }

  return best;
}

// Fast pose matcher for held/static user-recorded signs (e.g., holding up digit "5" or custom handshape)
export function matchHeldPose(
  currFrame: NormalizedSignFrame,
  candidates: CandidateTemplate[],
  maxDistanceThreshold = 0.46
): MatchResult | null {
  if ((!currFrame.hasLeftHand && !currFrame.hasRightHand) || candidates.length === 0) {
    return null;
  }

  let best: MatchResult | null = null;

  for (const candidate of candidates) {
    let bestSampleDist = Number.POSITIVE_INFINITY;
    for (const sample of candidate.samples) {
      if (!sample.frames || sample.frames.length === 0) continue;
      // Compare against middle representative frames of the recorded sample
      const midIdx = Math.floor(sample.frames.length / 2);
      const probeIndices = [
        Math.max(0, Math.floor(sample.frames.length * 0.25)),
        midIdx,
        Math.min(sample.frames.length - 1, Math.floor(sample.frames.length * 0.75)),
      ];
      let sum = 0;
      for (const idx of probeIndices) {
        sum += frameDistance(currFrame, sample.frames[idx]);
      }
      const avgDist = sum / probeIndices.length;
      if (avgDist < bestSampleDist) {
        bestSampleDist = avgDist;
      }
    }

    if (!Number.isFinite(bestSampleDist)) continue;
    const adjustedDist = Math.max(0, bestSampleDist - (candidate.priorityBoost ?? 0));
    if (adjustedDist > maxDistanceThreshold) continue;

    const confidence = Number(
      Math.max(0.45, Math.min(0.99, 1 - adjustedDist / (maxDistanceThreshold * 1.45))).toFixed(2)
    );

    if (!best || adjustedDist < best.distance) {
      best = {
        candidate,
        distance: Number(adjustedDist.toFixed(4)),
        confidence,
      };
    }
  }

  return best;
}

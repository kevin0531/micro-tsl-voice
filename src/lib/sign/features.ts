import type {
  MotionSample,
  NmmFrame,
  NmmSummary,
  NmmToneTag,
  NormalizedSignFrame,
  PreviewPoint,
} from '@/types/sign';

export interface RawLandmark {
  x: number;
  y: number;
  z?: number;
}

export interface RawFrameInput {
  leftHand: RawLandmark[] | null;
  rightHand: RawLandmark[] | null;
  leftShoulder: RawLandmark | null;
  rightShoulder: RawLandmark | null;
  nmm: NmmFrame;
}

const FINGERTIP_INDICES = [4, 8, 12, 16, 20] as const;
const FINGER_MCP_INDICES = [2, 5, 9, 13, 17] as const;

function dist2D(a: RawLandmark, b: RawLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function encodeSingleHand(
  hand: RawLandmark[] | null,
  originX: number,
  originY: number,
  shoulderScale: number
): number[] {
  if (!hand || hand.length < 21) {
    return Array(23).fill(0);
  }
  const wrist = hand[0];
  const palmSize = Math.max(0.03, dist2D(wrist, hand[9]));

  const wx = clamp((wrist.x - originX) / shoulderScale, -2.5, 2.5);
  const wy = clamp((wrist.y - originY) / shoulderScale, -2.5, 2.5);
  const wz = clamp((wrist.z ?? 0) / shoulderScale, -2.5, 2.5);

  const tipDx: number[] = [];
  const tipDy: number[] = [];
  const curls: number[] = [];

  for (let i = 0; i < 5; i += 1) {
    const tip = hand[FINGERTIP_INDICES[i]];
    const mcp = hand[FINGER_MCP_INDICES[i]];
    tipDx.push(clamp((tip.x - wrist.x) / palmSize, -2.5, 2.5));
    tipDy.push(clamp((tip.y - wrist.y) / palmSize, -2.5, 2.5));
    // Finger curl: 0 = fully extended, 1 = curled close to wrist/palm
    const tipDist = dist2D(tip, wrist);
    const mcpDist = Math.max(0.01, dist2D(mcp, wrist));
    const ratio = tipDist / mcpDist;
    const curl = clamp(1 - (ratio - 0.85) / 1.15, 0, 1);
    curls.push(curl);
  }

  // Spread: normalized distance between index tip and pinky tip
  const spread = clamp(dist2D(hand[8], hand[20]) / (palmSize * 1.4), 0, 1.5);
  // Hand orientation (wrist -> middle MCP angle normalized)
  const orient = Math.atan2(hand[9].y - wrist.y, hand[9].x - wrist.x) / Math.PI;

  return [wx, wy, wz, ...tipDx, ...tipDy, ...curls, spread, orient, 1];
}

function toPreviewPoints(
  hand: RawLandmark[] | null,
  originX: number,
  originY: number,
  shoulderScale: number
): PreviewPoint[] | null {
  if (!hand || hand.length < 21) return null;
  // Store compact 3-decimal normalized 2D coordinates (pure text numbers, zero video/image data)
  return hand.map((lm) => ({
    x: Number(clamp(0.5 + ((lm.x - originX) / shoulderScale) * 0.35, 0.04, 0.96).toFixed(3)),
    y: Number(clamp(0.56 + ((lm.y - originY) / shoulderScale) * 0.35, 0.04, 0.96).toFixed(3)),
  }));
}

export function normalizeRawFrame(raw: RawFrameInput, t = 0): NormalizedSignFrame {
  const hasShoulders = Boolean(raw.leftShoulder && raw.rightShoulder);
  const originX = hasShoulders
    ? ((raw.leftShoulder!.x + raw.rightShoulder!.x) / 2)
    : 0.5;
  const originY = hasShoulders
    ? ((raw.leftShoulder!.y + raw.rightShoulder!.y) / 2)
    : 0.58;
  const shoulderScale = hasShoulders
    ? Math.max(0.14, dist2D(raw.leftShoulder!, raw.rightShoulder!))
    : 0.34;

  const rightVec = encodeSingleHand(raw.rightHand, originX, originY, shoulderScale);
  const leftVec = encodeSingleHand(raw.leftHand, originX, originY, shoulderScale);

  const nmm: NmmFrame = {
    browRaise: Number(clamp(raw.nmm.browRaise, 0, 1).toFixed(3)),
    browFurrow: Number(clamp(raw.nmm.browFurrow, 0, 1).toFixed(3)),
    smile: Number(clamp(raw.nmm.smile, 0, 1).toFixed(3)),
    mouthOpen: Number(clamp(raw.nmm.mouthOpen, 0, 1).toFixed(3)),
    headYaw: Number(clamp(raw.nmm.headYaw, -1, 1).toFixed(3)),
    headPitch: Number(clamp(raw.nmm.headPitch, -1, 1).toFixed(3)),
  };

  const rightWristX = rightVec[0];
  const rightWristY = rightVec[1];
  const vec = [
    ...rightVec,
    ...leftVec,
    nmm.browRaise,
    nmm.browFurrow,
    nmm.smile,
    nmm.mouthOpen,
    nmm.headYaw,
    nmm.headPitch,
    t,
    rightWristX,
    rightWristY,
    raw.leftHand ? 1 : 0,
  ].map((n) => Number(n.toFixed(4)));

  return {
    t: Number(t.toFixed(3)),
    vec,
    hasLeftHand: Boolean(raw.leftHand && raw.leftHand.length >= 21),
    hasRightHand: Boolean(raw.rightHand && raw.rightHand.length >= 21),
    previewLeft: toPreviewPoints(raw.leftHand, originX, originY, shoulderScale),
    previewRight: toPreviewPoints(raw.rightHand, originX, originY, shoulderScale),
    nmm,
  };
}

export function summarizeNmm(frames: NormalizedSignFrame[]): NmmSummary {
  if (frames.length === 0) {
    return {
      browRaise: 0,
      browFurrow: 0,
      smile: 0,
      mouthOpen: 0,
      headNod: 0,
      headShake: 0,
      toneTag: 'neutral',
    };
  }

  let maxBrowRaise = 0;
  let maxBrowFurrow = 0;
  let avgSmile = 0;
  let maxMouthOpen = 0;
  let yawRangeMin = 1;
  let yawRangeMax = -1;
  let pitchRangeMin = 1;
  let pitchRangeMax = -1;

  for (const f of frames) {
    maxBrowRaise = Math.max(maxBrowRaise, f.nmm.browRaise);
    maxBrowFurrow = Math.max(maxBrowFurrow, f.nmm.browFurrow);
    avgSmile += f.nmm.smile;
    maxMouthOpen = Math.max(maxMouthOpen, f.nmm.mouthOpen);
    yawRangeMin = Math.min(yawRangeMin, f.nmm.headYaw);
    yawRangeMax = Math.max(yawRangeMax, f.nmm.headYaw);
    pitchRangeMin = Math.min(pitchRangeMin, f.nmm.headPitch);
    pitchRangeMax = Math.max(pitchRangeMax, f.nmm.headPitch);
  }

  avgSmile /= frames.length;
  const headShake = clamp((yawRangeMax - yawRangeMin) * 1.15, 0, 1);
  const headNod = clamp((pitchRangeMax - pitchRangeMin) * 1.15, 0, 1);

  let toneTag: NmmToneTag = 'neutral';
  if (headShake >= 0.48) {
    toneTag = 'negation';
  } else if (maxBrowRaise >= 0.52) {
    toneTag = 'question_yn';
  } else if (maxBrowFurrow >= 0.5) {
    toneTag = 'question_wh';
  } else if (avgSmile >= 0.55 || headNod >= 0.55) {
    toneTag = 'friendly';
  }

  return {
    browRaise: Number(maxBrowRaise.toFixed(2)),
    browFurrow: Number(maxBrowFurrow.toFixed(2)),
    smile: Number(avgSmile.toFixed(2)),
    mouthOpen: Number(maxMouthOpen.toFixed(2)),
    headNod: Number(headNod.toFixed(2)),
    headShake: Number(headShake.toFixed(2)),
    toneTag,
  };
}

export function resampleFrames(
  frames: NormalizedSignFrame[],
  targetLength = 24
): NormalizedSignFrame[] {
  if (frames.length === 0) return [];
  if (frames.length === 1) {
    return Array.from({ length: targetLength }, (_, i) => ({
      ...frames[0],
      t: Number((i / Math.max(1, targetLength - 1)).toFixed(3)),
    }));
  }

  const out: NormalizedSignFrame[] = [];
  for (let i = 0; i < targetLength; i += 1) {
    const t = i / Math.max(1, targetLength - 1);
    const exactIdx = t * (frames.length - 1);
    const lo = Math.floor(exactIdx);
    const hi = Math.min(frames.length - 1, Math.ceil(exactIdx));
    const alpha = exactIdx - lo;
    const a = frames[lo];
    const b = frames[hi];

    const vec = a.vec.map((v, k) =>
      Number((v * (1 - alpha) + (b.vec[k] ?? v) * alpha).toFixed(4))
    );

    const interpPreview = (
      pA: PreviewPoint[] | null,
      pB: PreviewPoint[] | null
    ): PreviewPoint[] | null => {
      if (!pA && !pB) return null;
      const baseA = pA ?? pB!;
      const baseB = pB ?? pA!;
      return baseA.map((pt, idx) => ({
        x: Number((pt.x * (1 - alpha) + baseB[idx].x * alpha).toFixed(3)),
        y: Number((pt.y * (1 - alpha) + baseB[idx].y * alpha).toFixed(3)),
      }));
    };

    out.push({
      t: Number(t.toFixed(3)),
      vec,
      hasLeftHand: alpha < 0.5 ? a.hasLeftHand : b.hasLeftHand,
      hasRightHand: alpha < 0.5 ? a.hasRightHand : b.hasRightHand,
      previewLeft: interpPreview(a.previewLeft, b.previewLeft),
      previewRight: interpPreview(a.previewRight, b.previewRight),
      nmm: {
        browRaise: Number((a.nmm.browRaise * (1 - alpha) + b.nmm.browRaise * alpha).toFixed(3)),
        browFurrow: Number((a.nmm.browFurrow * (1 - alpha) + b.nmm.browFurrow * alpha).toFixed(3)),
        smile: Number((a.nmm.smile * (1 - alpha) + b.nmm.smile * alpha).toFixed(3)),
        mouthOpen: Number((a.nmm.mouthOpen * (1 - alpha) + b.nmm.mouthOpen * alpha).toFixed(3)),
        headYaw: Number((a.nmm.headYaw * (1 - alpha) + b.nmm.headYaw * alpha).toFixed(3)),
        headPitch: Number((a.nmm.headPitch * (1 - alpha) + b.nmm.headPitch * alpha).toFixed(3)),
      },
    });
  }
  return out;
}

export function buildMotionSample(
  rawFrames: NormalizedSignFrame[],
  durationMs: number,
  id = `sample-${Date.now()}`
): MotionSample {
  const resampled = resampleFrames(rawFrames, 24);
  return {
    id,
    recordedAt: new Date().toISOString(),
    frameCount: resampled.length,
    durationMs: Math.max(300, Math.round(durationMs)),
    frames: resampled,
    nmmSummary: summarizeNmm(rawFrames),
  };
}

export function computeFrameMotionEnergy(
  prev: NormalizedSignFrame | null,
  curr: NormalizedSignFrame
): number {
  if (!prev) return 0;
  // Focus on hand coordinates + finger curls (first 46 dims)
  const dims = Math.min(46, prev.vec.length, curr.vec.length);
  let sum = 0;
  for (let i = 0; i < dims; i += 1) {
    sum += Math.abs(curr.vec[i] - prev.vec[i]);
  }
  return dims > 0 ? sum / dims : 0;
}

export function extractHeadPoseFromMatrix(matrixData: number[] | undefined): {
  yaw: number;
  pitch: number;
} {
  if (!matrixData || matrixData.length < 12) {
    return { yaw: 0, pitch: 0 };
  }
  // 4x4 column-major or row-major rotation matrix approximate yaw & pitch
  const r20 = matrixData[8] ?? 0;
  const r21 = matrixData[9] ?? 0;
  const r22 = matrixData[10] ?? 1;
  const yaw = clamp(Math.atan2(r20, Math.max(0.001, Math.abs(r22))) / 0.65, -1, 1);
  const pitch = clamp(Math.atan2(-r21, Math.max(0.001, Math.abs(r22))) / 0.65, -1, 1);
  return { yaw, pitch };
}

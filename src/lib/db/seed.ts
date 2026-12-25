import type { MotionSample, NormalizedSignFrame, NmmSummary, PreviewPoint, SignRegion, SignStyle } from '@/types/sign';

function createHandPose(
  cx: number,
  cy: number,
  spread: number,
  curl: number,
  tilt = 0
): PreviewPoint[] {
  const pts: PreviewPoint[] = [];
  // 0: wrist
  pts.push({ x: cx, y: cy + 0.1 });
  const fingerAngles = [-0.75, -0.35, 0, 0.35, 0.72];
  const fingerLengths = [0.07, 0.1, 0.115, 0.105, 0.085];

  for (let f = 0; f < 5; f += 1) {
    const angle = fingerAngles[f] * spread + tilt;
    const baseLen = fingerLengths[f];
    const effectiveCurl = f === 0 ? curl * 0.5 : curl;
    for (let j = 1; j <= 4; j += 1) {
      const ratio = (j / 4) * (1 - effectiveCurl * 0.55);
      pts.push({
        x: Math.min(0.95, Math.max(0.05, cx + Math.sin(angle) * baseLen * ratio * 1.4)),
        y: Math.min(0.95, Math.max(0.05, cy + 0.08 - Math.cos(angle) * baseLen * ratio * 1.5)),
      });
    }
  }
  return pts;
}

export function buildSyntheticMotion(
  id: string,
  pattern: 'chin_forward' | 'mouth_scoop' | 'cup_drink' | 'polite_tap' | 'support_lift' | 'chest_circle' | 'coffee_grind' | 'tower_up',
  nmmSummary: NmmSummary
): MotionSample {
  const frames: NormalizedSignFrame[] = [];
  const total = 24;

  for (let i = 0; i < total; i += 1) {
    const t = i / (total - 1);
    const wave = Math.sin(t * Math.PI * 2);
    const arc = Math.sin(t * Math.PI);

    let rx = 0.62;
    let ry = 0.55;
    let lx: number | null = null;
    let ly: number | null = null;
    let rSpread = 0.9;
    let rCurl = 0.15;

    switch (pattern) {
      case 'chin_forward': // 謝謝：手從下巴向前伸展
        rx = 0.54 + t * 0.14;
        ry = 0.38 + t * 0.14;
        rSpread = 0.6;
        rCurl = 0.08;
        break;
      case 'mouth_scoop': // 吃飯：右手模擬扒飯動作靠近嘴邊兩次
        rx = 0.54 + Math.abs(wave) * 0.05;
        ry = 0.44 - arc * 0.06 + Math.sin(t * Math.PI * 4) * 0.03;
        lx = 0.42;
        ly = 0.62;
        rSpread = 0.45;
        rCurl = 0.45;
        break;
      case 'cup_drink': // 喝水：C 手形舉杯至嘴前傾倒
        rx = 0.56 - arc * 0.04;
        ry = 0.62 - arc * 0.2;
        rSpread = 0.55;
        rCurl = 0.55;
        break;
      case 'polite_tap': // 請問：雙掌合起或向前微點
        rx = 0.58;
        ry = 0.52 - Math.abs(wave) * 0.07;
        lx = 0.42;
        ly = 0.52 - Math.abs(wave) * 0.07;
        rSpread = 0.5;
        rCurl = 0.12;
        break;
      case 'support_lift': // 幫忙：左手托住右手向上推
        rx = 0.53;
        ry = 0.64 - t * 0.16;
        lx = 0.46;
        ly = 0.68 - t * 0.16;
        rSpread = 0.65;
        rCurl = 0.5;
        break;
      case 'chest_circle': // 對不起：手掌於胸前畫圓
        rx = 0.52 + Math.cos(t * Math.PI * 2) * 0.08;
        ry = 0.56 + Math.sin(t * Math.PI * 2) * 0.07;
        rSpread = 0.7;
        rCurl = 0.1;
        break;
      case 'coffee_grind': // Coffee：右手在左手上方旋轉磨豆
        rx = 0.52 + Math.cos(t * Math.PI * 4) * 0.07;
        ry = 0.52 + Math.sin(t * Math.PI * 4) * 0.04;
        lx = 0.48;
        ly = 0.62;
        rSpread = 0.4;
        rCurl = 0.75;
        break;
      case 'tower_up': // 台北 101：雙手由下往上疊高高塔
        rx = 0.56 - t * 0.04;
        ry = 0.72 - t * 0.36;
        lx = 0.44 + t * 0.04;
        ly = 0.72 - t * 0.36;
        rSpread = 0.4;
        rCurl = 0.25;
        break;
    }

    const previewRight = createHandPose(rx, ry, rSpread, rCurl, wave * 0.15);
    const previewLeft = lx !== null && ly !== null ? createHandPose(lx, ly, 0.75, 0.35, -wave * 0.1) : null;

    // 56-dim compact normalized vector
    const vec: number[] = [
      // Right hand wrist + 5 fingertips + 5 curls (23 dims)
      rx - 0.5,
      ry - 0.5,
      0,
      ...Array.from({ length: 5 }, (_, k) => previewRight[k * 4 + 4].x - rx),
      ...Array.from({ length: 5 }, (_, k) => previewRight[k * 4 + 4].y - ry),
      ...Array.from({ length: 5 }, () => rCurl),
      rSpread,
      wave * 0.2,
      1, // right present
      // Left hand (23 dims)
      ...(previewLeft
        ? [
            (lx ?? 0.45) - 0.5,
            (ly ?? 0.6) - 0.5,
            0,
            ...Array.from({ length: 5 }, (_, k) => previewLeft[k * 4 + 4].x - (lx ?? 0.45)),
            ...Array.from({ length: 5 }, (_, k) => previewLeft[k * 4 + 4].y - (ly ?? 0.6)),
            ...Array.from({ length: 5 }, () => 0.35),
            0.75,
            -wave * 0.15,
            1,
          ]
        : Array(23).fill(0)),
      // 6 NMM + 4 extra kinematics = 10 dims -> total 56
      nmmSummary.browRaise,
      nmmSummary.browFurrow,
      nmmSummary.smile,
      nmmSummary.mouthOpen,
      nmmSummary.headShake * wave,
      nmmSummary.headNod * arc,
      t,
      rx,
      ry,
      previewLeft ? 1 : 0,
    ];

    frames.push({
      t,
      vec,
      hasLeftHand: Boolean(previewLeft),
      hasRightHand: true,
      previewLeft,
      previewRight,
      nmm: {
        browRaise: nmmSummary.browRaise,
        browFurrow: nmmSummary.browFurrow,
        smile: nmmSummary.smile,
        mouthOpen: nmmSummary.mouthOpen,
        headYaw: nmmSummary.headShake * wave,
        headPitch: nmmSummary.headNod * arc,
      },
    });
  }

  return {
    id,
    recordedAt: '2026-12-25T00:00:00.000Z',
    frameCount: total,
    durationMs: 1600,
    frames,
    nmmSummary,
  };
}

export interface FixedSymbolSeed {
  term: string;
  meaning: string;
  category: '數字（固定）' | '英文（固定）';
  handshapeNote: string;
  locationNote: string;
  movementNote: string;
  nmmNote: string;
  pose: FingerPoseSpec;
}

export interface FingerPoseSpec {
  // 0 = fully straight/extended, 1 = fully curled/folded
  thumb: number;
  index: number;
  middle: number;
  ring: number;
  pinky: number;
  spread?: number;
  tilt?: number;
  touchThumbIndex?: boolean;
  crossIndexMiddle?: boolean;
  motion?: 'static' | 'slight_wave' | 'j_hook' | 'z_zig';
}

function buildHandPoseFromFingers(
  cx: number,
  cy: number,
  spec: FingerPoseSpec,
  phase = 0
): PreviewPoint[] {
  const pts: PreviewPoint[] = [];
  const spread = spec.spread ?? 0.85;
  const tilt = (spec.tilt ?? 0) + Math.sin(phase) * 0.04;
  pts.push({ x: cx, y: cy + 0.12 }); // 0: wrist

  const baseAngles = [-0.82, -0.36, -0.02, 0.32, 0.68];
  const baseLengths = [0.085, 0.12, 0.135, 0.122, 0.098];
  const curls = [spec.thumb, spec.index, spec.middle, spec.ring, spec.pinky];

  for (let f = 0; f < 5; f += 1) {
    let angle = baseAngles[f] * spread + tilt;
    if (spec.crossIndexMiddle && f === 1) angle = 0.06 + tilt;
    if (spec.crossIndexMiddle && f === 2) angle = -0.06 + tilt;
    const curl = curls[f];
    const len = baseLengths[f];
    for (let j = 1; j <= 4; j += 1) {
      const ratio = (j / 4) * (1 - curl * 0.62);
      const bendY = curl > 0.6 && j >= 3 ? (j - 2) * 0.018 * curl : 0;
      pts.push({
        x: Number(Math.min(0.95, Math.max(0.05, cx + Math.sin(angle) * len * ratio * 1.45)).toFixed(3)),
        y: Number(Math.min(0.95, Math.max(0.05, cy + 0.1 - Math.cos(angle) * len * ratio * 1.55 + bendY)).toFixed(3)),
      });
    }
  }

  if (spec.touchThumbIndex) {
    const midX = Number(((pts[4].x + pts[8].x) / 2).toFixed(3));
    const midY = Number(((pts[4].y + pts[8].y) / 2).toFixed(3));
    pts[4] = { x: midX, y: midY };
    pts[8] = { x: midX, y: midY };
  }

  return pts;
}

export function buildFixedSymbolMotion(id: string, spec: FingerPoseSpec): MotionSample {
  const frames: NormalizedSignFrame[] = [];
  const total = 24;
  const nmmSummary: NmmSummary = {
    browRaise: 0.1,
    browFurrow: 0.05,
    smile: 0.25,
    mouthOpen: 0.15,
    headNod: 0.1,
    headShake: 0.02,
    toneTag: 'neutral',
  };

  for (let i = 0; i < total; i += 1) {
    const t = i / (total - 1);
    let rx = 0.54;
    let ry = 0.52;

    if (spec.motion === 'slight_wave') {
      rx = 0.54 + Math.sin(t * Math.PI * 2) * 0.04;
    } else if (spec.motion === 'j_hook') {
      rx = 0.56 - Math.sin(t * Math.PI) * 0.07;
      ry = 0.48 + t * 0.12 - Math.sin(t * Math.PI) * 0.03;
    } else if (spec.motion === 'z_zig') {
      rx = t < 0.33 ? 0.46 + t * 0.45 : t < 0.66 ? 0.61 - (t - 0.33) * 0.45 : 0.46 + (t - 0.66) * 0.45;
      ry = t < 0.33 ? 0.44 : t < 0.66 ? 0.44 + (t - 0.33) * 0.36 : 0.56;
    } else {
      // Subtle natural breathing/holding micro-motion
      ry = 0.52 - Math.sin(t * Math.PI) * 0.018;
    }

    const previewRight = buildHandPoseFromFingers(rx, ry, spec, t * Math.PI * 2);
    const curls = [spec.thumb, spec.index, spec.middle, spec.ring, spec.pinky];
    const spread = spec.spread ?? 0.85;
    const tilt = spec.tilt ?? 0;

    const vec: number[] = [
      rx - 0.5,
      ry - 0.5,
      0,
      ...Array.from({ length: 5 }, (_, k) => Number((previewRight[k * 4 + 4].x - rx).toFixed(4))),
      ...Array.from({ length: 5 }, (_, k) => Number((previewRight[k * 4 + 4].y - ry).toFixed(4))),
      ...curls,
      spread,
      tilt,
      1,
      ...Array(23).fill(0),
      nmmSummary.browRaise,
      nmmSummary.browFurrow,
      nmmSummary.smile,
      nmmSummary.mouthOpen,
      0,
      0,
      Number(t.toFixed(3)),
      Number(rx.toFixed(3)),
      Number(ry.toFixed(3)),
      0,
    ];

    frames.push({
      t: Number(t.toFixed(3)),
      vec,
      hasLeftHand: false,
      hasRightHand: true,
      previewLeft: null,
      previewRight,
      nmm: {
        browRaise: nmmSummary.browRaise,
        browFurrow: nmmSummary.browFurrow,
        smile: nmmSummary.smile,
        mouthOpen: nmmSummary.mouthOpen,
        headYaw: 0,
        headPitch: 0,
      },
    });
  }

  return {
    id,
    recordedAt: '2026-12-25T00:00:00.000Z',
    frameCount: total,
    durationMs: 1200,
    frames,
    nmmSummary,
  };
}

export const FIXED_DIGIT_SEEDS: FixedSymbolSeed[] = [
  { term: '0', meaning: '數字 0', category: '數字（固定）', handshapeNote: '五指合攏呈 O 形或輕握拳', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '可搭配口型「零」', pose: { thumb: 0.72, index: 0.78, middle: 0.82, ring: 0.85, pinky: 0.85, spread: 0.45, touchThumbIndex: true } },
  { term: '1', meaning: '數字 1', category: '數字（固定）', handshapeNote: '食指伸直，其餘四指收起', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '中性平述', pose: { thumb: 0.9, index: 0.05, middle: 0.92, ring: 0.95, pinky: 0.95, spread: 0.6 } },
  { term: '2', meaning: '數字 2', category: '數字（固定）', handshapeNote: '食指與中指伸直分開', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '中性平述', pose: { thumb: 0.9, index: 0.05, middle: 0.05, ring: 0.95, pinky: 0.95, spread: 0.95 } },
  { term: '3', meaning: '數字 3', category: '數字（固定）', handshapeNote: '食指、中指、無名指伸直（可由管理員增補台灣慣用比法）', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '中性平述', pose: { thumb: 0.9, index: 0.05, middle: 0.05, ring: 0.06, pinky: 0.95, spread: 0.9 } },
  { term: '4', meaning: '數字 4', category: '數字（固定）', handshapeNote: '四指伸直、大拇指內收', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '中性平述', pose: { thumb: 0.92, index: 0.05, middle: 0.05, ring: 0.05, pinky: 0.06, spread: 0.9 } },
  { term: '5', meaning: '數字 5', category: '數字（固定）', handshapeNote: '五指自然張開（管理員可再新增最多 3 組比法）', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '可搭配口型「五」', pose: { thumb: 0.05, index: 0.05, middle: 0.05, ring: 0.05, pinky: 0.05, spread: 1.05 } },
  { term: '6', meaning: '數字 6', category: '數字（固定）', handshapeNote: '台灣手語 6：大拇指與小指伸出', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '可搭配口型「六」', pose: { thumb: 0.05, index: 0.95, middle: 0.95, ring: 0.95, pinky: 0.05, spread: 1.05 } },
  { term: '7', meaning: '數字 7', category: '數字（固定）', handshapeNote: '台灣手語 7：大拇指與食指伸出呈七形', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '可搭配口型「七」', pose: { thumb: 0.05, index: 0.05, middle: 0.95, ring: 0.95, pinky: 0.95, spread: 1.0, tilt: 0.2 } },
  { term: '8', meaning: '數字 8', category: '數字（固定）', handshapeNote: '台灣手語 8：大拇指、食指、中指伸出', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '中性平述', pose: { thumb: 0.05, index: 0.05, middle: 0.05, ring: 0.95, pinky: 0.95, spread: 0.95 } },
  { term: '9', meaning: '數字 9', category: '數字（固定）', handshapeNote: '拇食指相扣成圓、其餘三指伸直', locationNote: '胸前中線偏上', movementNote: '靜態定格展示', nmmNote: '中性平述', pose: { thumb: 0.55, index: 0.6, middle: 0.06, ring: 0.06, pinky: 0.06, spread: 0.85, touchThumbIndex: true } },
  { term: '10', meaning: '數字 10', category: '數字（固定）', handshapeNote: '台灣手語 10：食中指交叉呈十字（或慣用晃動手勢）', locationNote: '胸前中線偏上', movementNote: '靜態定格或輕微晃動', nmmNote: '可搭配口型「十」', pose: { thumb: 0.9, index: 0.08, middle: 0.08, ring: 0.95, pinky: 0.95, spread: 0.4, crossIndexMiddle: true, motion: 'slight_wave' } },
];

const ENGLISH_LETTER_POSES: Record<string, { note: string; pose: FingerPoseSpec }> = {
  A: { note: '握拳、大拇指緊靠側面朝上', pose: { thumb: 0.18, index: 0.95, middle: 0.95, ring: 0.95, pinky: 0.95, spread: 0.5 } },
  B: { note: '四指併攏伸直、大拇指內收掌心', pose: { thumb: 0.92, index: 0.05, middle: 0.05, ring: 0.05, pinky: 0.05, spread: 0.45 } },
  C: { note: '五指微彎呈 C 字弧形', pose: { thumb: 0.45, index: 0.52, middle: 0.52, ring: 0.55, pinky: 0.58, spread: 0.72, tilt: 0.25 } },
  D: { note: '食指朝上伸直、其餘三指與拇指合圓', pose: { thumb: 0.65, index: 0.05, middle: 0.78, ring: 0.85, pinky: 0.88, spread: 0.6 } },
  E: { note: '四指彎曲收於拇指上方', pose: { thumb: 0.85, index: 0.82, middle: 0.82, ring: 0.84, pinky: 0.86, spread: 0.55 } },
  F: { note: '拇指與食指相扣成圓、其餘三指張開', pose: { thumb: 0.55, index: 0.6, middle: 0.05, ring: 0.05, pinky: 0.05, spread: 0.9, touchThumbIndex: true } },
  G: { note: '大拇指與食指橫向平伸指向側方', pose: { thumb: 0.2, index: 0.08, middle: 0.94, ring: 0.95, pinky: 0.95, spread: 0.55, tilt: 1.1 } },
  H: { note: '食指與中指併攏橫向平伸', pose: { thumb: 0.9, index: 0.06, middle: 0.06, ring: 0.95, pinky: 0.95, spread: 0.4, tilt: 1.15 } },
  I: { note: '僅小指伸直朝上、其餘握拳', pose: { thumb: 0.9, index: 0.95, middle: 0.95, ring: 0.95, pinky: 0.05, spread: 0.75 } },
  J: { note: '小指伸直於空中勾畫 J 軌跡', pose: { thumb: 0.9, index: 0.95, middle: 0.95, ring: 0.95, pinky: 0.05, spread: 0.75, motion: 'j_hook' } },
  K: { note: '食中指分開朝上、拇指置於兩指間', pose: { thumb: 0.22, index: 0.06, middle: 0.08, ring: 0.95, pinky: 0.95, spread: 0.9 } },
  L: { note: '大拇指與食指呈直角 L 形', pose: { thumb: 0.05, index: 0.05, middle: 0.95, ring: 0.95, pinky: 0.95, spread: 1.05 } },
  M: { note: '食中無名三指下扣蓋住大拇指', pose: { thumb: 0.92, index: 0.72, middle: 0.72, ring: 0.74, pinky: 0.95, spread: 0.5, tilt: 0.25 } },
  N: { note: '食中二指下扣蓋住大拇指', pose: { thumb: 0.92, index: 0.72, middle: 0.74, ring: 0.95, pinky: 0.95, spread: 0.5, tilt: 0.2 } },
  O: { note: '五指尖合攏成 O 形圓圈', pose: { thumb: 0.65, index: 0.72, middle: 0.75, ring: 0.78, pinky: 0.8, spread: 0.45, touchThumbIndex: true } },
  P: { note: 'K 手形向下傾斜指向前方', pose: { thumb: 0.25, index: 0.08, middle: 0.12, ring: 0.95, pinky: 0.95, spread: 0.8, tilt: 2.2 } },
  Q: { note: 'G 手形朝下指向地面', pose: { thumb: 0.2, index: 0.08, middle: 0.95, ring: 0.95, pinky: 0.95, spread: 0.55, tilt: 2.6 } },
  R: { note: '食指與中指交叉緊靠朝上', pose: { thumb: 0.9, index: 0.06, middle: 0.06, ring: 0.95, pinky: 0.95, spread: 0.4, crossIndexMiddle: true } },
  S: { note: '四指緊握成拳、大拇指橫扣於前', pose: { thumb: 0.88, index: 0.96, middle: 0.96, ring: 0.96, pinky: 0.96, spread: 0.4 } },
  T: { note: '握拳、大拇指自食中指縫間探出', pose: { thumb: 0.45, index: 0.86, middle: 0.95, ring: 0.95, pinky: 0.95, spread: 0.45 } },
  U: { note: '食指與中指併攏伸直朝上', pose: { thumb: 0.9, index: 0.05, middle: 0.05, ring: 0.95, pinky: 0.95, spread: 0.32 } },
  V: { note: '食指與中指分開呈 V 字', pose: { thumb: 0.9, index: 0.05, middle: 0.05, ring: 0.95, pinky: 0.95, spread: 1.05 } },
  W: { note: '食指、中指、無名指分開呈 W 字', pose: { thumb: 0.9, index: 0.05, middle: 0.05, ring: 0.05, pinky: 0.95, spread: 1.0 } },
  X: { note: '食指微彎呈勾狀、其餘收起', pose: { thumb: 0.88, index: 0.48, middle: 0.95, ring: 0.95, pinky: 0.95, spread: 0.55 } },
  Y: { note: '大拇指與小指張開伸出', pose: { thumb: 0.05, index: 0.95, middle: 0.95, ring: 0.95, pinky: 0.05, spread: 1.08 } },
  Z: { note: '食指伸直於空中書寫 Z 軌跡', pose: { thumb: 0.9, index: 0.05, middle: 0.95, ring: 0.95, pinky: 0.95, spread: 0.6, motion: 'z_zig' } },
};

export const FIXED_ENGLISH_SEEDS: FixedSymbolSeed[] = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  .split('')
  .map((letter) => ({
    term: letter,
    meaning: `英文字母 ${letter}（固定手指拼字詞條，管理員可修改與新增至多 3 組骨架）`,
    category: '英文（固定）' as const,
    handshapeNote: ENGLISH_LETTER_POSES[letter].note,
    locationNote: '胸前中線偏上',
    movementNote:
      letter === 'J' || letter === 'Z' ? '依字母軌跡移動書寫' : '靜態定格展示',
    nmmNote: '拼字時眼神平視對方',
    pose: ENGLISH_LETTER_POSES[letter].pose,
  }));

export interface SeedEntrySpec {
  term: string;
  meaning: string;
  category: string;
  style: SignStyle;
  region: SignRegion;
  handshapeNote: string;
  locationNote: string;
  movementNote: string;
  nmmNote: string;
  status: 'verified' | 'community_staging';
  pattern: Parameters<typeof buildSyntheticMotion>[1];
  nmm: NmmSummary;
  initialConfirmVotes: number;
  synonyms: Array<{ term: string; upvotes: number }>;
}

export const SEED_LEXICON_ENTRIES: SeedEntrySpec[] = [
  {
    term: '謝謝',
    meaning: '表達感謝與禮貌致意',
    category: '日常問候',
    style: 'tsl_natural',
    region: 'general',
    handshapeNote: '右手伸直併攏微曲（或拇食指微彎致意）',
    locationNote: '下巴／嘴前向對方延伸',
    movementNote: '由下巴前方自然向前微放，配合輕微點頭',
    nmmNote: '自然微笑並輕點頭，語氣更誠懇',
    status: 'verified',
    pattern: 'chin_forward',
    nmm: { browRaise: 0.15, browFurrow: 0.05, smile: 0.78, mouthOpen: 0.2, headNod: 0.65, headShake: 0.05, toneTag: 'friendly' },
    initialConfirmVotes: 5.0,
    synonyms: [
      { term: '感謝', upvotes: 3.0 },
      { term: '多謝', upvotes: 2.0 },
    ],
  },
  {
    term: '吃飯',
    meaning: '進食、用餐或詢問是否吃飽',
    category: '飲食生活',
    style: 'tsl_natural',
    region: 'general',
    handshapeNote: '左手托碗狀，右手併攏微彎作筷子扒飯狀',
    locationNote: '胸前至嘴部前方',
    movementNote: '右手朝嘴邊輕快扒動兩下',
    nmmNote: '搭配挑眉時常表示「你吃飯了嗎？」疑問語氣',
    status: 'verified',
    pattern: 'mouth_scoop',
    nmm: { browRaise: 0.25, browFurrow: 0.05, smile: 0.45, mouthOpen: 0.35, headNod: 0.2, headShake: 0.05, toneTag: 'neutral' },
    initialConfirmVotes: 4.5,
    synonyms: [
      { term: '用餐', upvotes: 3.0 },
      { term: '吃東西', upvotes: 2.0 },
    ],
  },
  {
    term: '喝水',
    meaning: '喝水、飲用飲料或口渴想喝東西',
    category: '飲食生活',
    style: 'tsl_natural',
    region: 'general',
    handshapeNote: '右手呈 C 字握杯手形',
    locationNote: '由胸側舉至嘴唇前方',
    movementNote: '手腕自然向嘴部傾斜作喝水動作',
    nmmNote: '可搭配輕微張嘴口型；加上挑眉為詢問「要喝水嗎？」',
    status: 'verified',
    pattern: 'cup_drink',
    nmm: { browRaise: 0.18, browFurrow: 0.05, smile: 0.3, mouthOpen: 0.55, headNod: 0.15, headShake: 0.05, toneTag: 'neutral' },
    initialConfirmVotes: 4.0,
    synonyms: [
      { term: '飲水', upvotes: 2.0 },
      { term: '口渴', upvotes: 2.5 },
    ],
  },
  {
    term: '請問',
    meaning: '禮貌起頭、向他人詢問資訊或路線',
    category: '日常問候',
    style: 'tsl_natural',
    region: 'general',
    handshapeNote: '雙手自然立掌或單掌微彎',
    locationNote: '胸前中線偏上',
    movementNote: '向前微幅點動致意，眼神注視對方',
    nmmNote: '眉毛微微上揚＋親切眼神，表示準備發問',
    status: 'verified',
    pattern: 'polite_tap',
    nmm: { browRaise: 0.68, browFurrow: 0.08, smile: 0.55, mouthOpen: 0.2, headNod: 0.25, headShake: 0.05, toneTag: 'question_yn' },
    initialConfirmVotes: 3.5,
    synonyms: [
      { term: '不好意思', upvotes: 3.0 },
      { term: '詢問', upvotes: 2.0 },
    ],
  },
  {
    term: '幫忙',
    meaning: '請求協助或表達願意幫助對方',
    category: '求助與醫療',
    style: 'tsl_natural',
    region: 'general',
    handshapeNote: '左手掌心朝上托住，右手握拳或立拳置於其上',
    locationNote: '胸前中線',
    movementNote: '雙手同步向上或朝受助方向輕推（具方向性動詞特色）',
    nmmNote: '向己方收代表「請幫我」，朝對方推代表「我幫你」',
    status: 'verified',
    pattern: 'support_lift',
    nmm: { browRaise: 0.35, browFurrow: 0.22, smile: 0.2, mouthOpen: 0.2, headNod: 0.2, headShake: 0.05, toneTag: 'emphasis' },
    initialConfirmVotes: 3.5,
    synonyms: [
      { term: '協助', upvotes: 2.0 },
      { term: '幫我', upvotes: 3.0 },
    ],
  },
  {
    term: '對不起',
    meaning: '表達歉意、不好意思打擾',
    category: '日常問候',
    style: 'tsl_natural',
    region: 'general',
    handshapeNote: '右手掌心貼近胸口（或食指微彎貼下巴，因地區略有差異）',
    locationNote: '胸口中央',
    movementNote: '順時針輕柔畫圓 1–2 圈',
    nmmNote: '眉頭微皺搭配誠懇歉意眼神，不可微笑過度以免語氣衝突',
    status: 'verified',
    pattern: 'chest_circle',
    nmm: { browRaise: 0.1, browFurrow: 0.58, smile: 0.05, mouthOpen: 0.15, headNod: 0.35, headShake: 0.1, toneTag: 'emphasis' },
    initialConfirmVotes: 3.0,
    synonyms: [
      { term: '抱歉', upvotes: 2.5 },
      { term: '拍謝', upvotes: 2.0 },
    ],
  },
  {
    term: 'Coffee',
    meaning: '咖啡／點咖啡（中英混用日常詞彙示範）',
    category: '飲食生活',
    style: 'tsl_natural',
    region: 'north',
    handshapeNote: '雙手握拳，右手疊在左手上方',
    locationNote: '胸前中央',
    movementNote: '右手作順時針旋轉磨咖啡豆動作',
    nmmNote: '點餐時可配合數字手勢（例如 1、2）與挑眉確認',
    status: 'verified',
    pattern: 'coffee_grind',
    nmm: { browRaise: 0.2, browFurrow: 0.05, smile: 0.5, mouthOpen: 0.25, headNod: 0.15, headShake: 0.05, toneTag: 'neutral' },
    initialConfirmVotes: 2.5,
    synonyms: [
      { term: '咖啡', upvotes: 3.0 },
      { term: '美式咖啡', upvotes: 1.5 },
    ],
  },
  {
    term: '台北 101',
    meaning: '台北 101 大樓／捷運站地標（社群沙盒詞彙示範）',
    category: '交通地點',
    style: 'tsl_natural',
    region: 'north',
    handshapeNote: '雙手模擬節節高升之寶塔層疊輪廓，或接續比數字 1-0-1',
    locationNote: '胸前由下往頭側上方延伸',
    movementNote: '雙手對稱向上分段收窄',
    nmmNote: '問路時搭配皺眉＋眼神詢問方向',
    status: 'community_staging',
    pattern: 'tower_up',
    nmm: { browRaise: 0.3, browFurrow: 0.35, smile: 0.25, mouthOpen: 0.2, headNod: 0.1, headShake: 0.05, toneTag: 'question_wh' },
    initialConfirmVotes: 2.0,
    synonyms: [
      { term: '101', upvotes: 2.5 },
      { term: 'Taipei 101', upvotes: 1.5 },
    ],
  },
];

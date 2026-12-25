import type { LiveRecognitionMode } from '@/types/sign';
import type { RawLandmark } from './features';

export interface StaticGestureMatch {
  token: string;
  label: string;
  category: 'starter' | 'digit' | 'english';
  confidence: number;
  hint: string;
}

interface FingerStates {
  thumb: boolean;
  index: boolean;
  middle: boolean;
  ring: boolean;
  pinky: boolean;
  thumbIndexTouch: boolean;
  indexMiddleSpread: boolean;
  indexMiddleCrossed: boolean;
  pointingUp: boolean;
  pointingSelf: boolean;
  pointingForward: boolean;
}

function dist(a: RawLandmark, b: RawLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function analyzeFingerStates(hand: RawLandmark[]): FingerStates | null {
  if (!hand || hand.length < 21) return null;

  const wrist = hand[0];
  const palmSize = Math.max(0.03, dist(wrist, hand[9]));

  const isExtended = (tipIdx: number, pipIdx: number, mcpIdx: number): boolean => {
    const tipDist = dist(hand[tipIdx], wrist);
    const pipDist = dist(hand[pipIdx], wrist);
    const mcpDist = dist(hand[mcpIdx], wrist);
    return tipDist > pipDist * 1.07 && tipDist > mcpDist * 1.25;
  };

  // Thumb extension: relaxed threshold so open palm "5" and Taiwan TSL "6/7" trigger reliably
  const thumbOutDist = dist(hand[4], hand[17]);
  const thumbIpDist = dist(hand[3], hand[17]);
  const thumb = thumbOutDist > thumbIpDist * 1.04 && dist(hand[4], hand[5]) > palmSize * 0.34;

  const index = isExtended(8, 6, 5);
  const middle = isExtended(12, 10, 9);
  const ring = isExtended(16, 14, 13);
  const pinky = isExtended(20, 18, 17);

  const thumbIndexTouch = dist(hand[4], hand[8]) < palmSize * 0.38;
  const indexMiddleSpread = dist(hand[8], hand[12]) > palmSize * 0.34;
  const indexMiddleCrossed = index && middle && !ring && !pinky && dist(hand[8], hand[12]) < palmSize * 0.22;
  const pointingUp = hand[8].y < hand[5].y - palmSize * 0.25;
  const pointingSelf = hand[8].y > hand[5].y - palmSize * 0.12 && Math.abs(hand[8].x - 0.5) < 0.2;
  const pointingForward = (hand[8].z ?? 0) < (hand[5].z ?? 0) - 0.04;

  return {
    thumb,
    index,
    middle,
    ring,
    pinky,
    thumbIndexTouch,
    indexMiddleSpread,
    indexMiddleCrossed,
    pointingUp,
    pointingSelf,
    pointingForward,
  };
}

export function classifyDigitHandshape(hand: RawLandmark[]): StaticGestureMatch | null {
  const f = analyzeFingerStates(hand);
  if (!f) return null;

  const extendedCount = [f.thumb, f.index, f.middle, f.ring, f.pinky].filter(Boolean).length;

  // Authentic Taiwan Sign Language (台灣手語) single-hand digit fallback (used ONLY if lexicon has no recorded skeleton):
  // 10: 食中指交叉十字
  if (!f.thumb && f.indexMiddleCrossed) {
    return { token: '10', label: '10', category: 'digit', confidence: 0.86, hint: '台灣手語 10（食中指交叉）' };
  }
  // 0: 手指合攏呈 O 形或握拳
  if ((f.thumbIndexTouch && !f.middle && !f.ring && !f.pinky) || extendedCount === 0) {
    return { token: '0', label: '0', category: 'digit', confidence: 0.86, hint: '手指合圓／握拳（數字 0）' };
  }
  // 5 (台灣手語 5): 僅伸大拇指（或五指全開）
  if (f.thumb && !f.index && !f.middle && !f.ring && !f.pinky) {
    return { token: '5', label: '5', category: 'digit', confidence: 0.92, hint: '台灣手語 5（大拇指）' };
  }
  if (f.thumb && f.index && f.middle && f.ring && f.pinky) {
    return { token: '5', label: '5', category: 'digit', confidence: 0.88, hint: '五指張開（數字 5）' };
  }
  // 6 (台灣手語 6 = 5+1): 大拇指＋食指（或大拇指＋小指）
  if ((f.thumb && f.index && !f.middle && !f.ring && !f.pinky) || (f.thumb && !f.index && !f.middle && !f.ring && f.pinky)) {
    return { token: '6', label: '6', category: 'digit', confidence: 0.9, hint: '台灣手語 6（拇指＋食指）' };
  }
  // 7 (台灣手語 7 = 5+2): 大拇指＋食指＋中指
  if (f.thumb && f.index && f.middle && !f.ring && !f.pinky) {
    return { token: '7', label: '7', category: 'digit', confidence: 0.9, hint: '台灣手語 7（拇指＋食指＋中指）' };
  }
  // 8 (台灣手語 8 = 5+3): 大拇指＋食指＋中指＋無名指
  if (f.thumb && f.index && f.middle && f.ring && !f.pinky) {
    return { token: '8', label: '8', category: 'digit', confidence: 0.9, hint: '台灣手語 8（拇＋食＋中＋無名指）' };
  }
  // 9: 拇食指相扣成圓＋其餘三指伸直
  if (f.thumbIndexTouch && f.middle && f.ring && f.pinky) {
    return { token: '9', label: '9', category: 'digit', confidence: 0.86, hint: '台灣手語 9' };
  }
  // 1: 僅食指伸直
  if (!f.thumb && f.index && !f.middle && !f.ring && !f.pinky) {
    return { token: '1', label: '1', category: 'digit', confidence: 0.94, hint: '食指伸直（數字 1）' };
  }
  // 2: 食指＋中指分開
  if (!f.thumb && f.index && f.middle && !f.ring && !f.pinky) {
    return { token: '2', label: '2', category: 'digit', confidence: 0.93, hint: '食指＋中指（數字 2）' };
  }
  // 3: 食指＋中指＋無名指
  if (!f.thumb && f.index && f.middle && f.ring && !f.pinky) {
    return { token: '3', label: '3', category: 'digit', confidence: 0.9, hint: '三指伸直（數字 3）' };
  }
  // 4: 四指伸直（不含大拇指）
  if (!f.thumb && f.index && f.middle && f.ring && f.pinky) {
    return { token: '4', label: '4', category: 'digit', confidence: 0.91, hint: '四指伸直（數字 4）' };
  }

  return null;
}

export function classifyEnglishHandshape(hand: RawLandmark[]): StaticGestureMatch | null {
  const f = analyzeFingerStates(hand);
  if (!f) return null;

  const wrist = hand[0];
  const palmSize = Math.max(0.03, dist(wrist, hand[9]));

  // O: Thumb & index touch, curled hand
  if (f.thumbIndexTouch && !f.middle && !f.ring && !f.pinky) {
    return { token: 'O', label: 'O', category: 'english', confidence: 0.86, hint: '手指成圓形（O）' };
  }
  // F: Thumb & index touch, other 3 fingers up
  if (f.thumbIndexTouch && f.middle && f.ring && f.pinky) {
    return { token: 'F', label: 'F', category: 'english', confidence: 0.87, hint: '拇食相扣、三指直（F）' };
  }
  // Y: Thumb + pinky
  if (f.thumb && !f.index && !f.middle && !f.ring && f.pinky) {
    return { token: 'Y', label: 'Y', category: 'english', confidence: 0.92, hint: '拇指＋小指（Y）' };
  }
  // I: Pinky only
  if (!f.thumb && !f.index && !f.middle && !f.ring && f.pinky) {
    return { token: 'I', label: 'I', category: 'english', confidence: 0.9, hint: '小指伸直（I）' };
  }
  // L: Thumb + index at right angle
  if (f.thumb && f.index && !f.middle && !f.ring && !f.pinky) {
    return { token: 'L', label: 'L', category: 'english', confidence: 0.91, hint: '拇指＋食指呈 L 形（L）' };
  }
  // D: Index straight up only
  if (!f.thumb && f.index && !f.middle && !f.ring && !f.pinky) {
    return { token: 'D', label: 'D', category: 'english', confidence: 0.85, hint: '食指朝上（D）' };
  }
  // V vs U: Index + middle
  if (!f.thumb && f.index && f.middle && !f.ring && !f.pinky) {
    if (f.indexMiddleSpread) {
      return { token: 'V', label: 'V', category: 'english', confidence: 0.91, hint: '食中指分開呈 V（V）' };
    }
    return { token: 'U', label: 'U', category: 'english', confidence: 0.86, hint: '食中指併攏（U）' };
  }
  // K: Thumb + index + middle
  if (f.thumb && f.index && f.middle && !f.ring && !f.pinky) {
    return { token: 'K', label: 'K', category: 'english', confidence: 0.84, hint: '拇指置食中指間（K）' };
  }
  // W: Three fingers up (index, middle, ring)
  if (!f.thumb && f.index && f.middle && f.ring && !f.pinky) {
    return { token: 'W', label: 'W', category: 'english', confidence: 0.9, hint: '食中無名指伸開（W）' };
  }
  // B: Four fingers up, thumb folded
  if (!f.thumb && f.index && f.middle && f.ring && f.pinky) {
    return { token: 'B', label: 'B', category: 'english', confidence: 0.89, hint: '四指併直、拇指內收（B）' };
  }
  // A: Fist with thumb on side
  if (f.thumb && !f.index && !f.middle && !f.ring && !f.pinky) {
    const thumbUp = hand[4].y < hand[2].y - palmSize * 0.12;
    return {
      token: 'A',
      label: 'A',
      category: 'english',
      confidence: thumbUp ? 0.86 : 0.82,
      hint: '握拳、大拇指靠側（A）',
    };
  }
  // S: Tight fist
  if (!f.thumb && !f.index && !f.middle && !f.ring && !f.pinky) {
    return { token: 'S', label: 'S', category: 'english', confidence: 0.82, hint: '緊握拳頭（S）' };
  }
  // ILY / 5 open -> space/hi or C
  if (f.thumb && f.index && !f.middle && !f.ring && f.pinky) {
    return { token: 'LOVE', label: 'I Love You', category: 'english', confidence: 0.92, hint: '拇＋食＋小指（愛你 / ILY）' };
  }

  return null;
}

export function classifyStarterTslHandshape(
  hand: RawLandmark[],
  shoulderMidY = 0.58
): StaticGestureMatch | null {
  const f = analyzeFingerStates(hand);
  if (!f) return null;

  const wristY = hand[0].y;

  // 好／讚：大拇指朝上，其餘四指收起
  if (f.thumb && !f.index && !f.middle && !f.ring && !f.pinky && hand[4].y < hand[3].y) {
    return {
      token: '好',
      label: '好',
      category: 'starter',
      confidence: 0.9,
      hint: '開箱基礎手勢：豎大拇指（好／沒問題）',
    };
  }
  // OK：拇指食指成圓＋三指直
  if (f.thumbIndexTouch && f.middle && f.ring && f.pinky) {
    return {
      token: 'OK',
      label: 'OK',
      category: 'starter',
      confidence: 0.9,
      hint: '開箱基礎手勢：OK（可以／沒問題）',
    };
  }
  // 愛你（國際／台灣通用 ILY 手形）
  if (f.thumb && f.index && !f.middle && !f.ring && f.pinky) {
    return {
      token: '愛你',
      label: '愛你',
      category: 'starter',
      confidence: 0.92,
      hint: '開箱基礎手勢：拇＋食＋小指（我愛你）',
    };
  }
  // 等一下／停：五指張開舉於胸前上方
  if (f.thumb && f.index && f.middle && f.ring && f.pinky && wristY < shoulderMidY + 0.12) {
    return {
      token: '等一下',
      label: '等一下',
      category: 'starter',
      confidence: 0.83,
      hint: '開箱基礎手勢：掌心朝前五指張開（等一下／你好）',
    };
  }
  // 我 vs 你：僅食指伸出（指向胸前中心為「我」，偏上／朝前為「你」）
  if (!f.thumb && f.index && !f.middle && !f.ring && !f.pinky) {
    if (f.pointingSelf && wristY > shoulderMidY - 0.14) {
      return {
        token: '我',
        label: '我',
        category: 'starter',
        confidence: 0.84,
        hint: '開箱基礎手勢：食指指胸前（我）',
      };
    }
    return {
      token: '你',
      label: '你',
      category: 'starter',
      confidence: 0.83,
      hint: '開箱基礎手勢：食指朝前（你）',
    };
  }

  return null;
}

export function classifyStaticGestureByMode(
  mode: LiveRecognitionMode,
  hand: RawLandmark[] | null,
  shoulderMidY?: number
): StaticGestureMatch | null {
  if (!hand || hand.length < 21) return null;
  if (mode === 'digits') return classifyDigitHandshape(hand);
  if (mode === 'english') return classifyEnglishHandshape(hand);
  return classifyStarterTslHandshape(hand, shoulderMidY);
}

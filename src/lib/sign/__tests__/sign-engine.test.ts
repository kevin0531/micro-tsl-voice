import { describe, expect, it } from 'vitest';
import {
  buildMotionSample,
  normalizeRawFrame,
  summarizeNmm,
  type RawLandmark,
} from '@/lib/sign/features';
import { computeDtwDistance, matchHeldPose, matchSignSequence } from '@/lib/sign/matcher';
import {
  classifyDigitHandshape,
  classifyEnglishHandshape,
  classifyStarterTslHandshape,
} from '@/lib/sign/static-classifier';
import { buildSyntheticMotion } from '@/lib/db/seed';

function makeHand(extended: {
  thumb?: boolean;
  index?: boolean;
  middle?: boolean;
  ring?: boolean;
  pinky?: boolean;
  touchThumbIndex?: boolean;
  spreadIndexMiddle?: boolean;
  wristX?: number;
  wristY?: number;
}): RawLandmark[] {
  const wx = extended.wristX ?? 0.5;
  const wy = extended.wristY ?? 0.65;
  const pts: RawLandmark[] = Array.from({ length: 21 }, () => ({ x: wx, y: wy, z: 0 }));

  // Palm knuckles (MCPs)
  pts[1] = { x: wx - 0.04, y: wy - 0.02, z: 0 };
  pts[2] = { x: wx - 0.07, y: wy - 0.05, z: 0 };
  pts[5] = { x: wx - 0.04, y: wy - 0.12, z: 0 };
  pts[9] = { x: wx, y: wy - 0.13, z: 0 };
  pts[13] = { x: wx + 0.04, y: wy - 0.12, z: 0 };
  pts[17] = { x: wx + 0.07, y: wy - 0.1, z: 0 };

  // Thumb
  if (extended.thumb) {
    pts[3] = { x: wx - 0.1, y: wy - 0.09, z: 0 };
    pts[4] = { x: wx - 0.14, y: wy - 0.14, z: 0 };
  } else {
    pts[3] = { x: wx - 0.03, y: wy - 0.08, z: 0 };
    pts[4] = { x: wx - 0.01, y: wy - 0.09, z: 0 };
  }

  const placeFinger = (mcpIdx: number, isExt: boolean, xOffset: number) => {
    const mcp = pts[mcpIdx];
    if (isExt) {
      pts[mcpIdx + 1] = { x: mcp.x + xOffset * 0.4, y: mcp.y - 0.06, z: 0 };
      pts[mcpIdx + 2] = { x: mcp.x + xOffset * 0.7, y: mcp.y - 0.11, z: 0 };
      pts[mcpIdx + 3] = { x: mcp.x + xOffset, y: mcp.y - 0.16, z: 0 };
    } else {
      pts[mcpIdx + 1] = { x: mcp.x, y: mcp.y - 0.02, z: 0 };
      pts[mcpIdx + 2] = { x: mcp.x, y: mcp.y + 0.02, z: 0 };
      pts[mcpIdx + 3] = { x: mcp.x, y: mcp.y + 0.04, z: 0 };
    }
  };

  const spread = extended.spreadIndexMiddle ? 0.04 : 0.004;
  placeFinger(5, Boolean(extended.index), -spread);
  placeFinger(9, Boolean(extended.middle), spread);
  placeFinger(13, Boolean(extended.ring), 0.02);
  placeFinger(17, Boolean(extended.pinky), 0.04);

  if (extended.touchThumbIndex) {
    pts[4] = { x: wx - 0.05, y: wy - 0.14, z: 0 };
    pts[8] = { x: wx - 0.045, y: wy - 0.145, z: 0 };
    pts[6] = { x: wx - 0.04, y: wy - 0.13, z: 0 };
    pts[7] = { x: wx - 0.045, y: wy - 0.14, z: 0 };
  }

  return pts;
}

describe('Taiwan Sign Language Feature & DTW Engine', () => {
  it('normalizes hand coordinates relative to shoulder center and width (scale invariance)', () => {
    const closeHand = makeHand({ index: true, wristX: 0.7, wristY: 0.6 });
    const fClose = normalizeRawFrame({
      leftHand: null,
      rightHand: closeHand,
      leftShoulder: { x: 0.3, y: 0.6, z: 0 },
      rightShoulder: { x: 0.7, y: 0.6, z: 0 }, // shoulder width = 0.4, center = (0.5, 0.6)
      nmm: { browRaise: 0.1, browFurrow: 0, smile: 0.2, mouthOpen: 0, headYaw: 0, headPitch: 0 },
    });

    const farHand = makeHand({ index: true, wristX: 0.6, wristY: 0.55 });
    const fFar = normalizeRawFrame({
      leftHand: null,
      rightHand: farHand,
      leftShoulder: { x: 0.4, y: 0.55, z: 0 },
      rightShoulder: { x: 0.6, y: 0.55, z: 0 }, // shoulder width = 0.2, center = (0.5, 0.55)
      nmm: { browRaise: 0.1, browFurrow: 0, smile: 0.2, mouthOpen: 0, headYaw: 0, headPitch: 0 },
    });

    // Both wrists sit right on rightShoulder -> normalized x = +0.5, y = 0
    expect(Math.abs(fClose.vec[0] - fFar.vec[0])).toBeLessThan(0.01);
    expect(Math.abs(fClose.vec[1] - fFar.vec[1])).toBeLessThan(0.01);
  });

  it('matches same gesture at different speed via DTW much closer than different gestures', () => {
    const baseNmm = {
      browRaise: 0.2,
      browFurrow: 0.05,
      smile: 0.3,
      mouthOpen: 0.1,
      headNod: 0.1,
      headShake: 0.05,
      toneTag: 'neutral' as const,
    };
    const thankYou = buildSyntheticMotion('m-thanks', 'chin_forward', baseNmm);
    const drinkWater = buildSyntheticMotion('m-drink', 'cup_drink', baseNmm);
    // Simulate a faster query (half frames resampled back to 24)
    const fastThankYou = buildMotionSample(
      thankYou.frames.filter((_, idx) => idx % 2 === 0),
      900
    );

    const distSame = computeDtwDistance(fastThankYou.frames, thankYou.frames);
    const distDiff = computeDtwDistance(fastThankYou.frames, drinkWater.frames);
    expect(distSame).toBeLessThan(distDiff);

    const best = matchSignSequence(fastThankYou.frames, [
      { id: 'c1', term: '謝謝', source: 'lexicon', samples: [thankYou] },
      { id: 'c2', term: '喝水', source: 'lexicon', samples: [drinkWater] },
    ]);
    expect(best?.candidate.term).toBe('謝謝');
  });

  it('detects Non-Manual Markers (NMM) tone tags for brow raise and head shake', () => {
    const browFrames = Array.from({ length: 10 }, (_, i) =>
      normalizeRawFrame(
        {
          leftHand: null,
          rightHand: makeHand({ index: true }),
          leftShoulder: { x: 0.35, y: 0.6, z: 0 },
          rightShoulder: { x: 0.65, y: 0.6, z: 0 },
          nmm: { browRaise: 0.72, browFurrow: 0.05, smile: 0.1, mouthOpen: 0.1, headYaw: 0, headPitch: 0 },
        },
        i / 9
      )
    );
    expect(summarizeNmm(browFrames).toneTag).toBe('question_yn');

    const shakeFrames = Array.from({ length: 10 }, (_, i) =>
      normalizeRawFrame(
        {
          leftHand: null,
          rightHand: makeHand({ index: true }),
          leftShoulder: { x: 0.35, y: 0.6, z: 0 },
          rightShoulder: { x: 0.65, y: 0.6, z: 0 },
          nmm: {
            browRaise: 0.1,
            browFurrow: 0.2,
            smile: 0.05,
            mouthOpen: 0.1,
            headYaw: i % 2 === 0 ? -0.4 : 0.4,
            headPitch: 0,
          },
        },
        i / 9
      )
    );
    expect(summarizeNmm(shakeFrames).toneTag).toBe('negation');
  });

  it('classifies Taiwan Sign Language digits (0-9), English fingerspelling (A-Z), and starter signs', () => {
    // Authentic TSL digits: 5 (thumb), 6 (thumb+index), 7 (thumb+index+middle), 8 (thumb+index+middle+ring)
    expect(classifyDigitHandshape(makeHand({ thumb: true }))?.token).toBe('5');
    expect(classifyDigitHandshape(makeHand({ thumb: true, index: true }))?.token).toBe('6');
    expect(classifyDigitHandshape(makeHand({ thumb: true, index: true, middle: true }))?.token).toBe('7');
    expect(
      classifyDigitHandshape(makeHand({ thumb: true, index: true, middle: true, ring: true }))?.token
    ).toBe('8');
    // Digit 2 (index + middle)
    expect(classifyDigitHandshape(makeHand({ index: true, middle: true }))?.token).toBe('2');

    // English V (index + middle spread) vs Y (thumb + pinky) vs L (thumb + index)
    expect(
      classifyEnglishHandshape(makeHand({ index: true, middle: true, spreadIndexMiddle: true }))?.token
    ).toBe('V');
    expect(classifyEnglishHandshape(makeHand({ thumb: true, pinky: true }))?.token).toBe('Y');
    expect(classifyEnglishHandshape(makeHand({ thumb: true, index: true }))?.token).toBe('L');

    // Starter TSL sign: 好 (thumbs up) & OK
    expect(classifyStarterTslHandshape(makeHand({ thumb: true }))?.token).toBe('好');
    expect(
      classifyStarterTslHandshape(
        makeHand({ touchThumbIndex: true, middle: true, ring: true, pinky: true })
      )?.token
    ).toBe('OK');
  });

  it('recognizes a user-recorded static digit 5 pose even if MediaPipe flips Left/Right handedness', () => {
    const openFiveRight = normalizeRawFrame({
      leftHand: null,
      rightHand: makeHand({ thumb: true, index: true, middle: true, ring: true, pinky: true }),
      leftShoulder: { x: 0.3, y: 0.6, z: 0 },
      rightShoulder: { x: 0.7, y: 0.6, z: 0 },
      nmm: { browRaise: 0.1, browFurrow: 0, smile: 0.2, mouthOpen: 0, headYaw: 0, headPitch: 0 },
    });

    const recordedFive = buildMotionSample(
      Array.from({ length: 10 }, () => openFiveRight),
      1500,
      'rec-5'
    );

    // Query with MediaPipe flipping the exact same open-5 hand to leftHand & slightly shifted wrist
    const openFiveFlippedLeft = normalizeRawFrame({
      leftHand: makeHand({
        thumb: true,
        index: true,
        middle: true,
        ring: true,
        pinky: true,
        wristX: 0.56,
        wristY: 0.62,
      }),
      rightHand: null,
      leftShoulder: { x: 0.3, y: 0.6, z: 0 },
      rightShoulder: { x: 0.7, y: 0.6, z: 0 },
      nmm: { browRaise: 0.1, browFurrow: 0, smile: 0.2, mouthOpen: 0, headYaw: 0, headPitch: 0 },
    });

    const matched = matchHeldPose(openFiveFlippedLeft, [
      { id: 'slot-1', term: '5', source: 'slot', samples: [recordedFive], priorityBoost: 0.04 },
    ]);
    expect(matched?.candidate.term).toBe('5');
    expect(matched!.confidence).toBeGreaterThan(0.75);
  });
});

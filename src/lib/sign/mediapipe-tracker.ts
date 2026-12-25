'use client';

import type {
  FaceLandmarker,
  HandLandmarker,
  PoseLandmarker,
} from '@mediapipe/tasks-vision';
import type { NmmFrame } from '@/types/sign';
import { extractHeadPoseFromMatrix, type RawFrameInput, type RawLandmark } from './features';

// MediaPipe Tasks Vision browser-only singleton tracker (0 token, zero media storage)
export interface TrackerStatus {
  ready: boolean;
  loading: boolean;
  error: string | null;
  activeModels: string[];
}

export interface TrackedVisualOutput {
  raw: RawFrameInput;
  handsForDraw: RawLandmark[][];
  shouldersForDraw: { left: RawLandmark | null; right: RawLandmark | null };
  faceDetected: boolean;
}

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const HAND_MODEL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const FACE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const POSE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

export class TslMediaPipeTracker {
  private handLandmarker: HandLandmarker | null = null;
  private faceLandmarker: FaceLandmarker | null = null;
  private poseLandmarker: PoseLandmarker | null = null;
  private initialized = false;
  private initializingPromise: Promise<string[]> | null = null;
  private frameCounter = 0;
  private cachedNmm: NmmFrame = {
    browRaise: 0,
    browFurrow: 0,
    smile: 0,
    mouthOpen: 0,
    headYaw: 0,
    headPitch: 0,
  };
  private cachedShoulders: { left: RawLandmark | null; right: RawLandmark | null } = {
    left: null,
    right: null,
  };
  private cachedFaceDetected = false;

  async init(): Promise<string[]> {
    if (this.initialized) {
      return this.getActiveModels();
    }
    if (this.initializingPromise) {
      return this.initializingPromise;
    }

    this.initializingPromise = (async () => {
      const vision = await import('@mediapipe/tasks-vision');
      const fileset = await vision.FilesetResolver.forVisionTasks(WASM_CDN);

      // Load HandLandmarker (required), FaceLandmarker + PoseLandmarker (progressive enhancement)
      const [hand, face, pose] = await Promise.allSettled([
        vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.45,
          minHandPresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        }),
        vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        }),
        vision.PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: POSE_MODEL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numPoses: 1,
        }),
      ]);

      if (hand.status === 'fulfilled') {
        this.handLandmarker = hand.value;
      } else {
        // CPU fallback if GPU delegate fails on some mobile browsers
        this.handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numHands: 2,
        });
      }

      if (face.status === 'fulfilled') {
        this.faceLandmarker = face.value;
      }
      if (pose.status === 'fulfilled') {
        this.poseLandmarker = pose.value;
      }

      this.initialized = true;
      return this.getActiveModels();
    })();

    return this.initializingPromise;
  }

  getActiveModels(): string[] {
    const active: string[] = [];
    if (this.handLandmarker) active.push('雙手骨架 (21點)');
    if (this.faceLandmarker) active.push('臉部非手控表情 (52 Blendshapes)');
    if (this.poseLandmarker) active.push('肩膀姿態正規化');
    return active;
  }

  detectForVideo(video: HTMLVideoElement, timestampMs: number): TrackedVisualOutput | null {
    if (!this.initialized || !this.handLandmarker || video.readyState < 2) {
      return null;
    }

    this.frameCounter += 1;
    const handRes = this.handLandmarker.detectForVideo(video, timestampMs);

    let leftHand: RawLandmark[] | null = null;
    let rightHand: RawLandmark[] | null = null;
    const handsForDraw: RawLandmark[][] = [];

    if (handRes.landmarks && handRes.landmarks.length > 0) {
      for (let i = 0; i < handRes.landmarks.length; i += 1) {
        const lm = handRes.landmarks[i] as RawLandmark[];
        handsForDraw.push(lm);
        const handedness = handRes.handednesses?.[i]?.[0]?.categoryName;
        if (handedness === 'Left' && !leftHand) {
          leftHand = lm;
        } else if (handedness === 'Right' && !rightHand) {
          rightHand = lm;
        } else if (!rightHand) {
          rightHand = lm;
        } else if (!leftHand) {
          leftHand = lm;
        }
      }
    }

    // Run Face & Pose every 2nd frame to stay silky smooth & cool on iPhone / Android
    if (this.frameCounter % 2 === 0) {
      if (this.faceLandmarker) {
        const faceRes = this.faceLandmarker.detectForVideo(video, timestampMs);
        const categories = faceRes.faceBlendshapes?.[0]?.categories;
        if (categories && categories.length > 0) {
          this.cachedFaceDetected = true;
          const score = (name: string) =>
            categories.find((c) => c.categoryName === name)?.score ?? 0;

          const browRaise = Math.max(
            score('browInnerUp'),
            (score('browOuterUpLeft') + score('browOuterUpRight')) / 2
          );
          const browFurrow = (score('browDownLeft') + score('browDownRight')) / 2;
          const smile = (score('mouthSmileLeft') + score('mouthSmileRight')) / 2;
          const mouthOpen = score('jawOpen');
          const matrix = faceRes.facialTransformationMatrixes?.[0]?.data;
          const { yaw, pitch } = extractHeadPoseFromMatrix(matrix);

          this.cachedNmm = {
            browRaise,
            browFurrow,
            smile,
            mouthOpen,
            headYaw: yaw,
            headPitch: pitch,
          };
        } else {
          this.cachedFaceDetected = false;
        }
      }

      if (this.poseLandmarker) {
        const poseRes = this.poseLandmarker.detectForVideo(video, timestampMs);
        const poseLm = poseRes.landmarks?.[0];
        if (poseLm && poseLm.length > 12) {
          this.cachedShoulders = {
            left: poseLm[11] as RawLandmark,
            right: poseLm[12] as RawLandmark,
          };
        }
      }
    }

    return {
      raw: {
        leftHand,
        rightHand,
        leftShoulder: this.cachedShoulders.left,
        rightShoulder: this.cachedShoulders.right,
        nmm: this.cachedNmm,
      },
      handsForDraw,
      shouldersForDraw: this.cachedShoulders,
      faceDetected: this.cachedFaceDetected,
    };
  }

  close(): void {
    this.handLandmarker?.close();
    this.faceLandmarker?.close();
    this.poseLandmarker?.close();
    this.handLandmarker = null;
    this.faceLandmarker = null;
    this.poseLandmarker = null;
    this.initialized = false;
    this.initializingPromise = null;
  }
}

export const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

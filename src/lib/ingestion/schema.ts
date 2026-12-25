import { z } from 'zod';

// Strictly text/numeric JSON parameters ONLY — zero video, audio, or image binary storage.
export const previewPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const nmmFrameSchema = z.object({
  browRaise: z.number().min(0).max(1),
  browFurrow: z.number().min(0).max(1),
  smile: z.number().min(0).max(1),
  mouthOpen: z.number().min(0).max(1),
  headYaw: z.number().min(-1).max(1),
  headPitch: z.number().min(-1).max(1),
});

export const nmmSummarySchema = z.object({
  browRaise: z.number().min(0).max(1),
  browFurrow: z.number().min(0).max(1),
  smile: z.number().min(0).max(1),
  mouthOpen: z.number().min(0).max(1),
  headNod: z.number().min(0).max(1),
  headShake: z.number().min(0).max(1),
  toneTag: z.enum(['neutral', 'question_yn', 'question_wh', 'negation', 'friendly', 'emphasis']),
});

export const normalizedFrameSchema = z.object({
  t: z.number().min(0).max(1),
  vec: z.array(z.number().finite()).min(16).max(128),
  hasLeftHand: z.boolean(),
  hasRightHand: z.boolean(),
  previewLeft: z.array(previewPointSchema).length(21).nullable(),
  previewRight: z.array(previewPointSchema).length(21).nullable(),
  nmm: nmmFrameSchema,
});

export const motionSampleSchema = z.object({
  id: z.string().min(1).max(80),
  recordedAt: z.string().min(1).max(64),
  frameCount: z.number().int().min(4).max(48),
  durationMs: z.number().int().min(200).max(15000),
  frames: z.array(normalizedFrameSchema).min(4).max(48),
  nmmSummary: nmmSummarySchema,
});

export const externalSignRecordSchema = z.object({
  sourceId: z.number().int().positive(),
  sourceUrl: z.string().min(1).max(300),
  term: z.string().min(1).max(36),
  meaning: z.string().min(1).max(200),
  category: z.string().min(1).max(32).default('外部匯入詞彙'),
  style: z.enum(['tsl_natural', 'signed_chinese']).default('tsl_natural'),
  region: z.enum(['general', 'north', 'central', 'south']).default('general'),
  handshapeNote: z.string().max(200).default(''),
  locationNote: z.string().max(200).default(''),
  movementNote: z.string().max(200).default(''),
  nmmNote: z.string().max(200).default(''),
  canonicalMotion: motionSampleSchema,
});

export type ExternalSignRecordInput = z.infer<typeof externalSignRecordSchema>;

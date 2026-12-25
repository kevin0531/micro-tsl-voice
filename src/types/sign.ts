export type SignStyle = 'tsl_natural' | 'signed_chinese';
export type SignRegion = 'general' | 'north' | 'central' | 'south';
export type LexiconStatus = 'community_staging' | 'verified' | 'disputed' | 'archived';
export type OutputLanguage = 'zh-TW' | 'en' | 'bilingual';
export type LiveRecognitionMode = 'tsl_words' | 'digits' | 'english';
export type SpecialAction = 'clear_screen_3x' | 'backspace_last';
export type NmmToneTag =
  | 'neutral'
  | 'question_yn'
  | 'question_wh'
  | 'negation'
  | 'friendly'
  | 'emphasis';

export interface NmmFrame {
  browRaise: number; // 0..1 挑眉（是非疑問／驚訝）
  browFurrow: number; // 0..1 皺眉（疑問詞問句／嚴肅）
  smile: number; // 0..1 微笑（友善語氣）
  mouthOpen: number; // 0..1 嘴型開合（口型輔助）
  headYaw: number; // -1..1 左右轉頭（搖頭否定）
  headPitch: number; // -1..1 上下點頭（肯定）
}

export interface NmmSummary {
  browRaise: number;
  browFurrow: number;
  smile: number;
  mouthOpen: number;
  headNod: number;
  headShake: number;
  toneTag: NmmToneTag;
}

export interface PreviewPoint {
  x: number;
  y: number;
}

export interface NormalizedSignFrame {
  t: number; // 0..1
  vec: number[]; // Fixed-length 56-dim normalized feature vector for DTW
  hasLeftHand: boolean;
  hasRightHand: boolean;
  previewLeft: PreviewPoint[] | null; // 21 landmarks in normalized 0..1 canvas space
  previewRight: PreviewPoint[] | null; // 21 landmarks in normalized 0..1 canvas space
  nmm: NmmFrame;
}

export interface MotionSample {
  id: string;
  recordedAt: string;
  frameCount: number;
  durationMs: number;
  frames: NormalizedSignFrame[]; // Resampled to 24 frames
  nmmSummary: NmmSummary;
}

export interface PersonalSlot {
  id: number;
  contributorId: string;
  slotIndex: number; // Sequential sign number (unlimited signs; each sign defines 1..5 terms)
  term: string; // Primary term (terms[0])
  terms: string[]; // 1..5 distinct words/terms for this single sign gesture
  meaning: string;
  style: SignStyle;
  region: SignRegion;
  nmmHint: string;
  samples: MotionSample[];
  linkedLexiconId: number | null;
  updatedAt: string;
}

export interface LexiconSynonym {
  id: number;
  entryId: number;
  synonymTerm: string;
  proposedBy: string;
  weightedUpvotes: number;
  weightedDownvotes: number;
  netScore: number;
  status: 'active' | 'hidden';
  userVote: 'synonym_up' | 'reject' | null;
  createdAt: string;
}

export interface LexiconEntry {
  id: number;
  term: string;
  meaning: string;
  category: string;
  style: SignStyle;
  region: SignRegion;
  handshapeNote: string;
  locationNote: string;
  movementNote: string;
  nmmNote: string;
  canonicalMotion: MotionSample | null; // First skeleton for backward compatibility
  canonicalMotions: MotionSample[]; // Up to 3 distinct skeleton variations per entry
  status: LexiconStatus;
  creatorId: string;
  version: number;
  sourceId: number | null;
  weightedConfirmVotes: number;
  weightedRejectVotes: number;
  netScore: number;
  uniqueConfirmVoters: number;
  uniqueRejectVoters: number;
  totalVotes: number;
  synonyms: LexiconSynonym[]; // Always sorted by netScore DESC (即時最高票優先)
  topDisplayTerm: string; // Highest-voted phrasing for instant compose confirmation
  userVote: 'confirm' | 'reject' | null;
  specialAction: SpecialAction | null; // Optional special trigger (e.g. repeat 3x in live studio to clear screen)
  expiresAt: string | null; // 7-day retention deadline for user-submitted pending entries
  daysRemaining: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContributorProfile {
  id: string;
  displayName: string;
  role: 'member' | 'curator';
  trustScore: number;
  trustWeight: number;
  status: 'active' | 'watch' | 'restricted';
  createdAt: string;
}

export interface AuditLogItem {
  id: number;
  actorId: string;
  actorName: string;
  action: string;
  targetType: string;
  targetId: number | null;
  summary: string;
  createdAt: string;
}

export interface ExternalSource {
  id: number;
  name: string;
  baseUrl: string;
  licenseNote: string;
  complianceStatus: 'approved_whitelist' | 'pending_review' | 'local_prototype';
  importedCount: number;
  createdAt: string;
}

export interface GlossToken {
  id: string;
  term: string;
  source: 'slot' | 'lexicon' | 'starter' | 'digit' | 'english' | 'manual';
  confidence: number;
  style?: SignStyle;
  lexiconEntryId?: number | null;
  slotIndex?: number | null;
  specialAction?: SpecialAction | null;
  nmm: NmmSummary;
  topSynonyms: Array<{
    synonymId?: number;
    term: string;
    netScore: number;
  }>;
}

export interface ComposeRequest {
  glosses: Array<{
    term: string;
    style?: SignStyle;
    confidence?: number;
    nmm: NmmSummary;
    topSynonyms?: Array<{ term: string; netScore: number }>;
  }>;
  outputLanguage: OutputLanguage;
  dialect?: SignStyle;
}

export interface ComposeResponse {
  sentence: string;
  englishSentence: string;
  grammarNote: string;
  alternatives: string[];
  engine: 'gemini_cloud' | 'browser_builtin_ai' | 'local_tsl_rule';
  modelName: string;
  tokenUsage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

import type { LexiconStatus, MotionSample } from '@/types/sign';

export const ANTI_VANDALISM_POLICY = {
  maxTermsPerSign: 5,
  maxSkeletonsPerSign: 3,
  maxVotesPerMinute: 15,
  maxEntriesPerHour: 30,
  maxSynonymsPerHour: 20,
  promotionMinWeightedNet: 3.0,
  promotionMinApprovalRatio: 0.75,
  promotionMinUniqueVoters: 3,
  disputeMinWeightedReject: 3.0,
  disputeMinRejectRatio: 0.6,
  disputeMinUniqueVoters: 3,
  stagingArchiveMinWeightedReject: 3.0,
  stagingArchiveMinRejectRatio: 0.7,
  minMotionFrames: 4,
  minHandPresenceRatio: 0.25,
} as const;

const BLOCKED_PATTERNS = [
  /<script/i,
  /javascript:/i,
  /drop\s+table/i,
  /select\s+\*\s+from/i,
  /(.)\1{5,}/, // Repeated single character spam like aaaaaa or 哈哈哈哈哈哈
];

// Allow Traditional/Simplified CJK, English letters, digits, spaces, and common short punctuation (- / & + .)
const VALID_TERM_REGEX = /^[\p{Script=Han}A-Za-z0-9\s\-/&+.()（）?!？！]{1,36}$/u;

export interface ValidationResult {
  ok: boolean;
  reason?: string;
  sanitized?: string;
}

export function validateTermContent(rawTerm: string, label = '詞彙'): ValidationResult {
  const sanitized = rawTerm.trim().replace(/\s+/g, ' ');
  if (!sanitized) {
    return { ok: false, reason: `${label}不可為空白。` };
  }
  if (sanitized.length > 36) {
    return { ok: false, reason: `${label}長度不可超過 36 個字元。` };
  }
  if (!VALID_TERM_REGEX.test(sanitized)) {
    return {
      ok: false,
      reason: `${label}僅接受繁體中文、英文字母、數字與常用標點符號，請勿輸入特殊控制字元。`,
    };
  }
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(sanitized)) {
      return {
        ok: false,
        reason: `${label}疑似包含重複亂碼或異常字元，已被系統防破壞檢核攔截。`,
      };
    }
  }
  return { ok: true, sanitized };
}

export function validateNoteContent(rawText: string, maxLen = 200): ValidationResult {
  const sanitized = rawText.trim().replace(/\s+/g, ' ');
  if (sanitized.length > maxLen) {
    return { ok: false, reason: `說明文字不可超過 ${maxLen} 字。` };
  }
  for (const pattern of BLOCKED_PATTERNS.slice(0, 4)) {
    if (pattern.test(sanitized)) {
      return { ok: false, reason: '說明內容包含不允許的語法片段。' };
    }
  }
  return { ok: true, sanitized };
}

export function validateMotionSample(sample: MotionSample | null | undefined): ValidationResult {
  if (!sample || !Array.isArray(sample.frames)) {
    return { ok: false, reason: '缺少動作骨架資料。' };
  }
  if (sample.frames.length < ANTI_VANDALISM_POLICY.minMotionFrames) {
    return {
      ok: false,
      reason: `有效影格數不足（至少需 ${ANTI_VANDALISM_POLICY.minMotionFrames} 幀），請重新錄製完整手語動作。`,
    };
  }

  let handFrames = 0;
  let hasNonZeroFeature = false;

  for (let i = 0; i < sample.frames.length; i += 1) {
    const f = sample.frames[i];
    if (f.hasLeftHand || f.hasRightHand) {
      handFrames += 1;
    }
    if (Array.isArray(f.vec)) {
      for (let k = 0; k < Math.min(46, f.vec.length); k += 1) {
        if (Math.abs(f.vec[k]) > 0.0001) {
          hasNonZeroFeature = true;
          break;
        }
      }
    }
  }

  const handRatio = handFrames / sample.frames.length;
  if (handRatio < ANTI_VANDALISM_POLICY.minHandPresenceRatio || !hasNonZeroFeature) {
    return {
      ok: false,
      reason: '未偵測到有效手部骨架（短中期不限靜態或動態動作，但須有手部入鏡，防止全空資料寫入詞庫）。',
    };
  }

  return { ok: true };
}

// Tight, balanced trust weight scale (1.0 - 1.5) so score differences stay reasonable while still dampening bad actors
export function calculateTrustWeight(
  trustScore: number,
  status: 'active' | 'watch' | 'restricted' = 'active'
): number {
  if (status === 'restricted') return 0.3;
  if (status === 'watch') return 0.6;
  if (trustScore >= 80) return 1.5;
  if (trustScore >= 40) return 1.3;
  if (trustScore >= 15) return 1.1;
  if (trustScore < -10) return 0.5;
  return 1.0;
}

export interface ConsensusMetrics {
  currentStatus: LexiconStatus;
  weightedConfirm: number;
  weightedReject: number;
  uniqueConfirmVoters: number;
  uniqueRejectVoters: number;
}

export interface ConsensusDecision {
  nextStatus: LexiconStatus;
  changed: boolean;
  reason: string;
}

export function evaluateEntryConsensus(metrics: ConsensusMetrics): ConsensusDecision {
  const totalWeight = metrics.weightedConfirm + metrics.weightedReject;
  const netWeight = metrics.weightedConfirm - metrics.weightedReject;
  const approvalRatio = totalWeight > 0 ? metrics.weightedConfirm / totalWeight : 0;
  const rejectRatio = totalWeight > 0 ? metrics.weightedReject / totalWeight : 0;

  if (metrics.currentStatus === 'community_staging') {
    if (
      netWeight >= ANTI_VANDALISM_POLICY.promotionMinWeightedNet &&
      approvalRatio >= ANTI_VANDALISM_POLICY.promotionMinApprovalRatio &&
      metrics.uniqueConfirmVoters >= ANTI_VANDALISM_POLICY.promotionMinUniqueVoters
    ) {
      return {
        nextStatus: 'verified',
        changed: true,
        reason: `達社群共識門檻（加權淨票 ${netWeight.toFixed(1)}、同意率 ${Math.round(approvalRatio * 100)}%、${metrics.uniqueConfirmVoters} 位獨立貢獻者），自動升級為已驗證詞彙。`,
      };
    }

    if (
      metrics.weightedReject >= ANTI_VANDALISM_POLICY.stagingArchiveMinWeightedReject &&
      rejectRatio >= ANTI_VANDALISM_POLICY.stagingArchiveMinRejectRatio &&
      metrics.uniqueRejectVoters >= ANTI_VANDALISM_POLICY.disputeMinUniqueVoters
    ) {
      return {
        nextStatus: 'archived',
        changed: true,
        reason: `沙盒詞條經 ${metrics.uniqueRejectVoters} 位貢獻者否定（否定率 ${Math.round(rejectRatio * 100)}%），移出公開候選清單。`,
      };
    }
  }

  if (metrics.currentStatus === 'verified') {
    if (
      metrics.weightedReject >= ANTI_VANDALISM_POLICY.disputeMinWeightedReject &&
      rejectRatio >= ANTI_VANDALISM_POLICY.disputeMinRejectRatio &&
      metrics.uniqueRejectVoters >= ANTI_VANDALISM_POLICY.disputeMinUniqueVoters
    ) {
      return {
        nextStatus: 'disputed',
        changed: true,
        reason: `達爭議保護門檻（${metrics.uniqueRejectVoters} 位獨立貢獻者提出否定），已轉為爭議檢視並鎖定原版本，防止單方惡意刪除。`,
      };
    }
  }

  if (metrics.currentStatus === 'disputed') {
    if (
      netWeight >= ANTI_VANDALISM_POLICY.promotionMinWeightedNet &&
      approvalRatio >= ANTI_VANDALISM_POLICY.promotionMinApprovalRatio &&
      metrics.uniqueConfirmVoters >= ANTI_VANDALISM_POLICY.promotionMinUniqueVoters
    ) {
      return {
        nextStatus: 'verified',
        changed: true,
        reason: '經社群重新複核達高共識，恢復為已驗證正式詞彙。',
      };
    }
  }

  return {
    nextStatus: metrics.currentStatus,
    changed: false,
    reason: '維持目前狀態。',
  };
}

import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  checkAndRecordRateLimit,
  getDb,
  listLexiconEntries,
  recordAuditLog,
} from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';
import {
  ANTI_VANDALISM_POLICY,
  calculateTrustWeight,
  evaluateEntryConsensus,
} from '@/lib/security/anti-vandalism';
import type { LexiconStatus } from '@/types/sign';

const voteSchema = z.object({
  targetType: z.enum(['entry', 'synonym']),
  targetId: z.number().int().positive(),
  voteType: z.enum(['confirm', 'synonym_up', 'reject']),
  reason: z.string().max(120).default(''),
});

export async function POST(request: Request) {
  const { contributor, cookieToSet } = await getOrCreateContributor();

  if (contributor.role !== 'curator') {
    const limit = checkAndRecordRateLimit(
      contributor.id,
      'vote',
      ANTI_VANDALISM_POLICY.maxVotesPerMinute,
      60_000
    );
    if (!limit.allowed) {
      return attachContributorCookie(
        NextResponse.json(
          {
            error: `防刷票保護：每分鐘最多投票 ${ANTI_VANDALISM_POLICY.maxVotesPerMinute} 次，請於 ${limit.retryAfterSec} 秒後再試。`,
          },
          { status: 429 }
        ),
        cookieToSet
      );
    }
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return attachContributorCookie(
      NextResponse.json({ error: '無效的 JSON 內容。' }, { status: 400 }),
      cookieToSet
    );
  }

  const parsed = voteSchema.safeParse(body);
  if (!parsed.success) {
    return attachContributorCookie(
      NextResponse.json({ error: '投票參數不正確。' }, { status: 400 }),
      cookieToSet
    );
  }

  const { targetType, targetId, voteType, reason } = parsed.data;
  if (targetType === 'entry' && voteType === 'synonym_up') {
    return attachContributorCookie(
      NextResponse.json({ error: '詞條本身僅支援 confirm（認同）或 reject（否定）。' }, { status: 400 }),
      cookieToSet
    );
  }
  if (targetType === 'synonym' && voteType === 'confirm') {
    return attachContributorCookie(
      NextResponse.json({ error: '近義詞僅支援 synonym_up（支持近義）或 reject（否定）。' }, { status: 400 }),
      cookieToSet
    );
  }

  const db = getDb();
  const now = new Date().toISOString();

  // Verify target exists
  let entryIdForConsensus: number | null = null;
  let targetLabel = '';

  if (targetType === 'entry') {
    const row = db
      .prepare('SELECT id, term, status FROM lexicon_entries WHERE id = ?')
      .get(targetId) as { id: number; term: string; status: LexiconStatus } | undefined;
    if (!row) {
      return attachContributorCookie(
        NextResponse.json({ error: '找不到投票目標詞彙。' }, { status: 404 }),
        cookieToSet
      );
    }
    entryIdForConsensus = row.id;
    targetLabel = row.term;
  } else {
    const row = db
      .prepare('SELECT id, entry_id, synonym_term FROM lexicon_synonyms WHERE id = ?')
      .get(targetId) as { id: number; entry_id: number; synonym_term: string } | undefined;
    if (!row) {
      return attachContributorCookie(
        NextResponse.json({ error: '找不到投票目標近義詞。' }, { status: 404 }),
        cookieToSet
      );
    }
    entryIdForConsensus = row.entry_id;
    targetLabel = row.synonym_term;
  }

  // Deduplicated vote per contributor with clean toggle-off when clicking the same vote again
  const existingVote = db
    .prepare(
      'SELECT vote_type FROM votes WHERE target_type = ? AND target_id = ? AND contributor_id = ?'
    )
    .get(targetType, targetId, contributor.id) as { vote_type: string } | undefined;

  const weight = calculateTrustWeight(contributor.trustScore, contributor.status);
  let toggledOff = false;

  if (existingVote && existingVote.vote_type === voteType) {
    db.prepare(
      'DELETE FROM votes WHERE target_type = ? AND target_id = ? AND contributor_id = ?'
    ).run(targetType, targetId, contributor.id);
    toggledOff = true;
  } else {
    db.prepare(
      `INSERT INTO votes (target_type, target_id, contributor_id, vote_type, reason, weight_snapshot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(target_type, target_id, contributor_id) DO UPDATE SET
         vote_type = excluded.vote_type,
         reason = excluded.reason,
         weight_snapshot = excluded.weight_snapshot,
         created_at = excluded.created_at`
    ).run(targetType, targetId, contributor.id, voteType, reason.trim(), weight, now);
  }

  let consensusMessage = toggledOff
    ? '已取消剛才的評分，列表已即時更新。'
    : '評分已計入，並依即時最高票重新排序。';

  if (targetType === 'entry' && entryIdForConsensus !== null) {
    const entryRow = db
      .prepare('SELECT status FROM lexicon_entries WHERE id = ?')
      .get(entryIdForConsensus) as { status: LexiconStatus };

    const stats = db
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN vote_type = 'confirm' THEN weight_snapshot ELSE 0 END), 0) AS w_confirm,
          COALESCE(SUM(CASE WHEN vote_type = 'reject' THEN weight_snapshot ELSE 0 END), 0) AS w_reject,
          COUNT(DISTINCT CASE WHEN vote_type = 'confirm' THEN contributor_id END) AS u_confirm,
          COUNT(DISTINCT CASE WHEN vote_type = 'reject' THEN contributor_id END) AS u_reject
         FROM votes
         WHERE target_type = 'entry' AND target_id = ?`
      )
      .get(entryIdForConsensus) as {
      w_confirm: number;
      w_reject: number;
      u_confirm: number;
      u_reject: number;
    };

    const decision = evaluateEntryConsensus({
      currentStatus: entryRow.status,
      weightedConfirm: stats.w_confirm,
      weightedReject: stats.w_reject,
      uniqueConfirmVoters: stats.u_confirm,
      uniqueRejectVoters: stats.u_reject,
    });

    if (decision.changed) {
      db.prepare('UPDATE lexicon_entries SET status = ?, updated_at = ? WHERE id = ?').run(
        decision.nextStatus,
        now,
        entryIdForConsensus
      );
      recordAuditLog(
        contributor.id,
        'consensus_status_change',
        'entry',
        entryIdForConsensus,
        `「${targetLabel}」狀態變更為 ${decision.nextStatus}：${decision.reason}`
      );
      consensusMessage = decision.reason;
    }
  }

  // Reward modest participation trust (+1) up to cap of 35 from voting alone
  if (contributor.trustScore < 35) {
    const nextScore = contributor.trustScore + 1;
    const nextWeight = calculateTrustWeight(nextScore, contributor.status);
    db.prepare('UPDATE contributors SET trust_score = ?, trust_weight = ? WHERE id = ?').run(
      nextScore,
      nextWeight,
      contributor.id
    );
  }

  const voteLabel =
    voteType === 'confirm' ? '認同' : voteType === 'synonym_up' ? '支持近義' : '否定';
  recordAuditLog(
    contributor.id,
    `vote_${voteType}`,
    targetType,
    targetId,
    `對${targetType === 'entry' ? '詞彙' : '近義詞'}「${targetLabel}」投下「${voteLabel}」（權重 ${weight.toFixed(1)}）${reason.trim() ? `：${reason.trim()}` : ''}`
  );

  // Return immediately re-sorted list (即時最高票排最前面)
  const entries = listLexiconEntries({ contributorId: contributor.id, sort: 'top_votes' });
  const updatedEntry = entries.find((e) => e.id === entryIdForConsensus) ?? null;

  return attachContributorCookie(
    NextResponse.json({
      message: consensusMessage,
      entry: updatedEntry,
      entries,
    }),
    cookieToSet
  );
}

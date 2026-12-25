import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  checkAndRecordRateLimit,
  getDb,
  listLexiconEntries,
  recordAuditLog,
} from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';
import { ANTI_VANDALISM_POLICY, validateTermContent } from '@/lib/security/anti-vandalism';

const synonymSchema = z.object({
  synonymTerm: z.string().min(1).max(36),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const entryId = Number(rawId);
  const { contributor, cookieToSet } = await getOrCreateContributor();

  if (!Number.isInteger(entryId) || entryId <= 0) {
    return attachContributorCookie(
      NextResponse.json({ error: '無效的詞彙編號。' }, { status: 400 }),
      cookieToSet
    );
  }

  if (contributor.role !== 'curator') {
    const limit = checkAndRecordRateLimit(
      contributor.id,
      'create_synonym',
      ANTI_VANDALISM_POLICY.maxSynonymsPerHour,
      3600_000
    );
    if (!limit.allowed) {
      return attachContributorCookie(
        NextResponse.json(
          { error: `近義詞提案過於頻繁，請於 ${limit.retryAfterSec} 秒後再試。` },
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

  const parsed = synonymSchema.safeParse(body);
  if (!parsed.success) {
    return attachContributorCookie(
      NextResponse.json({ error: '請輸入有效的近義詞。' }, { status: 400 }),
      cookieToSet
    );
  }

  const check = validateTermContent(parsed.data.synonymTerm, '近義詞');
  if (!check.ok || !check.sanitized) {
    return attachContributorCookie(
      NextResponse.json({ error: check.reason }, { status: 400 }),
      cookieToSet
    );
  }

  const db = getDb();
  const entry = db
    .prepare("SELECT id, term FROM lexicon_entries WHERE id = ? AND status != 'archived'")
    .get(entryId) as { id: number; term: string } | undefined;
  if (!entry) {
    return attachContributorCookie(
      NextResponse.json({ error: '找不到目標詞彙。' }, { status: 404 }),
      cookieToSet
    );
  }

  if (entry.term === check.sanitized) {
    return attachContributorCookie(
      NextResponse.json({ error: '近義詞不可與主詞彙完全相同。' }, { status: 400 }),
      cookieToSet
    );
  }

  const now = new Date().toISOString();
  try {
    const res = db
      .prepare(
        `INSERT INTO lexicon_synonyms (entry_id, synonym_term, proposed_by, status, created_at)
         VALUES (?, ?, ?, 'active', ?)`
      )
      .run(entryId, check.sanitized, contributor.id, now);
    const synId = Number(res.lastInsertRowid);

    // Proposer automatically casts 1 weighted synonym_up vote
    db.prepare(
      `INSERT OR IGNORE INTO votes (target_type, target_id, contributor_id, vote_type, reason, weight_snapshot, created_at)
       VALUES ('synonym', ?, ?, 'synonym_up', '近義提案初始票', ?, ?)`
    ).run(synId, contributor.id, contributor.trustWeight, now);

    recordAuditLog(
      contributor.id,
      'propose_synonym',
      'synonym',
      synId,
      `為「${entry.term}」新增近義詞「${check.sanitized}」`
    );
  } catch {
    return attachContributorCookie(
      NextResponse.json({ error: `近義詞「${check.sanitized}」已存在，請直接對它投票支持。` }, { status: 409 }),
      cookieToSet
    );
  }

  const entries = listLexiconEntries({ contributorId: contributor.id, sort: 'top_votes' });
  const updated = entries.find((e) => e.id === entryId) ?? null;

  return attachContributorCookie(
    NextResponse.json({ entry: updated, entries }, { status: 201 }),
    cookieToSet
  );
}

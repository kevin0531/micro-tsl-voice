import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getDb, listLexiconEntries, recordAuditLog } from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';

const reviewSchema = z.object({
  action: z.enum(['approve', 'reject', 'extend_7d']),
  note: z.string().max(120).default(''),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const entryId = Number(rawId);
  const { contributor, cookieToSet } = await getOrCreateContributor();

  if (contributor.role !== 'curator') {
    return attachContributorCookie(
      NextResponse.json(
        { error: '權限不足：僅「詞庫管理員（Curator）」可審查詞彙上架申請。' },
        { status: 403 }
      ),
      cookieToSet
    );
  }

  if (!Number.isInteger(entryId) || entryId <= 0) {
    return attachContributorCookie(
      NextResponse.json({ error: '無效的詞彙編號。' }, { status: 400 }),
      cookieToSet
    );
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

  const parsed = reviewSchema.safeParse(body);
  if (!parsed.success) {
    return attachContributorCookie(
      NextResponse.json({ error: '審查動作參數不正確。' }, { status: 400 }),
      cookieToSet
    );
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT id, term, status FROM lexicon_entries WHERE id = ?')
    .get(entryId) as { id: number; term: string; status: string } | undefined;

  if (!existing) {
    return attachContributorCookie(
      NextResponse.json({ error: '找不到該詞彙。' }, { status: 404 }),
      cookieToSet
    );
  }

  const now = new Date().toISOString();
  let message = '';

  if (parsed.data.action === 'approve') {
    db.prepare(
      "UPDATE lexicon_entries SET status = 'verified', expires_at = NULL, updated_at = ? WHERE id = ?"
    ).run(now, entryId);
    recordAuditLog(
      contributor.id,
      'curator_approve',
      'entry',
      entryId,
      `詞庫管理員審查通過「${existing.term}」，已正式收錄進台灣手語詞彙庫${parsed.data.note ? `（${parsed.data.note}）` : ''}`
    );
    message = `已審查通過「${existing.term}」，正式收錄進台灣手語詞彙庫！`;
  } else if (parsed.data.action === 'reject') {
    db.prepare(
      "UPDATE lexicon_entries SET status = 'archived', updated_at = ? WHERE id = ?"
    ).run(now, entryId);
    recordAuditLog(
      contributor.id,
      'curator_reject',
      'entry',
      entryId,
      `詞庫管理員審查退回並下架「${existing.term}」${parsed.data.note ? `（原因：${parsed.data.note}）` : ''}`
    );
    message = `已審查退回並下架「${existing.term}」。`;
  } else {
    const nextExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare(
      "UPDATE lexicon_entries SET status = 'community_staging', expires_at = ?, updated_at = ? WHERE id = ?"
    ).run(nextExpiry, now, entryId);
    recordAuditLog(
      contributor.id,
      'curator_extend_7d',
      'entry',
      entryId,
      `詞庫管理員延長「${existing.term}」待審查保留期 7 天`
    );
    message = `已將「${existing.term}」的待審查保留期延長 7 天。`;
  }

  const entries = listLexiconEntries({ contributorId: contributor.id, sort: 'top_votes' });
  return attachContributorCookie(
    NextResponse.json({ message, entries }),
    cookieToSet
  );
}

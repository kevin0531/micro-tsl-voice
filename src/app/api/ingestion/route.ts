import { NextResponse } from 'next/server';
import {
  getDb,
  listExternalSources,
  listLexiconEntries,
  recordAuditLog,
} from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';
import { externalSignRecordSchema } from '@/lib/ingestion/schema';
import { validateMotionSample, validateNoteContent, validateTermContent } from '@/lib/security/anti-vandalism';

export async function GET() {
  const { contributor, cookieToSet } = await getOrCreateContributor();
  if (contributor.role !== 'curator') {
    return attachContributorCookie(
      NextResponse.json(
        { error: '權限不足：僅「詞庫管理員（Curator）」可檢視外部來源與匯入管理。' },
        { status: 403 }
      ),
      cookieToSet
    );
  }
  const sources = listExternalSources();
  return attachContributorCookie(NextResponse.json({ contributor, sources }), cookieToSet);
}

// Accepts ONLY pure text/numeric JSON landmark parameters & gesture descriptions — zero video/audio storage!
export async function POST(request: Request) {
  const { contributor, cookieToSet } = await getOrCreateContributor();
  if (contributor.role !== 'curator') {
    return attachContributorCookie(
      NextResponse.json(
        { error: '權限不足：僅「詞庫管理員（Curator）」可執行外部骨架參數匯入。' },
        { status: 403 }
      ),
      cookieToSet
    );
  }

  // Curator role is exempt from anti-vandalism rate limits during batch ingestion

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return attachContributorCookie(
      NextResponse.json({ error: '請提供有效的純字符 JSON 骨架參數。' }, { status: 400 }),
      cookieToSet
    );
  }

  const parsed = externalSignRecordSchema.safeParse(body);
  if (!parsed.success) {
    return attachContributorCookie(
      NextResponse.json(
        { error: '外部匯入參數格式不正確（僅接收骨架向量與比法字符參數，禁止影音檔）。' },
        { status: 400 }
      ),
      cookieToSet
    );
  }

  const termCheck = validateTermContent(parsed.data.term, '匯入詞彙');
  if (!termCheck.ok || !termCheck.sanitized) {
    return attachContributorCookie(
      NextResponse.json({ error: termCheck.reason }, { status: 400 }),
      cookieToSet
    );
  }

  const meaningCheck = validateNoteContent(parsed.data.meaning, 200);
  if (!meaningCheck.ok || !meaningCheck.sanitized) {
    return attachContributorCookie(
      NextResponse.json({ error: meaningCheck.reason }, { status: 400 }),
      cookieToSet
    );
  }

  const motionCheck = validateMotionSample(parsed.data.canonicalMotion);
  if (!motionCheck.ok) {
    return attachContributorCookie(
      NextResponse.json({ error: motionCheck.reason }, { status: 400 }),
      cookieToSet
    );
  }

  const db = getDb();
  const source = db
    .prepare('SELECT id, name FROM external_sources WHERE id = ?')
    .get(parsed.data.sourceId) as { id: number; name: string } | undefined;

  if (!source) {
    return attachContributorCookie(
      NextResponse.json({ error: '找不到指定的來源白名單設定。' }, { status: 404 }),
      cookieToSet
    );
  }

  const now = new Date().toISOString();
  const entryRes = db
    .prepare(
      `INSERT INTO lexicon_entries (
        term, meaning, category, style, region,
        handshape_note, location_note, movement_note, nmm_note,
        canonical_motion_json, status, creator_id, version, source_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'community_staging', ?, 1, ?, ?, ?)`
    )
    .run(
      termCheck.sanitized,
      meaningCheck.sanitized,
      parsed.data.category,
      parsed.data.style,
      parsed.data.region,
      parsed.data.handshapeNote.trim(),
      parsed.data.locationNote.trim(),
      parsed.data.movementNote.trim(),
      parsed.data.nmmNote.trim(),
      JSON.stringify(parsed.data.canonicalMotion),
      contributor.id,
      source.id,
      now,
      now
    );

  const entryId = Number(entryRes.lastInsertRowid);

  db.prepare(
    `INSERT INTO ingestion_jobs (source_id, source_url, term, status, created_entry_id, created_at)
     VALUES (?, ?, ?, 'imported_staging', ?, ?)`
  ).run(source.id, parsed.data.sourceUrl, termCheck.sanitized, entryId, now);

  db.prepare('UPDATE external_sources SET imported_count = imported_count + 1 WHERE id = ?').run(
    source.id
  );

  recordAuditLog(
    contributor.id,
    'ingest_landmark_json',
    'entry',
    entryId,
    `從「${source.name}」匯入純字符骨架參數「${termCheck.sanitized}」至沙盒（零影音儲存）`
  );

  const entries = listLexiconEntries({ contributorId: contributor.id, sort: 'top_votes' });
  const sources = listExternalSources();

  return attachContributorCookie(
    NextResponse.json(
      {
        message: `已將「${termCheck.sanitized}」的純字符骨架與比法參數匯入社群沙盒（未存任何影音檔）。`,
        entryId,
        entries,
        sources,
      },
      { status: 201 }
    ),
    cookieToSet
  );
}

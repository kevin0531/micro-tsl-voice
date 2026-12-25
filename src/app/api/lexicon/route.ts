import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  checkAndRecordRateLimit,
  getDb,
  listLexiconEntries,
  parseCanonicalMotions,
  recordAuditLog,
} from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';
import {
  ANTI_VANDALISM_POLICY,
  validateMotionSample,
  validateNoteContent,
  validateTermContent,
} from '@/lib/security/anti-vandalism';
import { motionSampleSchema } from '@/lib/ingestion/schema';
import type { LexiconStatus, SignStyle } from '@/types/sign';

const createLexiconSchema = z.object({
  targetEntryId: z.number().int().positive().nullable().optional(),
  term: z.string().min(1).max(36),
  meaning: z.string().min(1).max(200),
  category: z.string().min(1).max(32).default('日常對話'),
  style: z.enum(['tsl_natural', 'signed_chinese']).default('tsl_natural'),
  region: z.enum(['general', 'north', 'central', 'south']).default('general'),
  handshapeNote: z.string().max(200).default(''),
  locationNote: z.string().max(200).default(''),
  movementNote: z.string().max(200).default(''),
  nmmNote: z.string().max(200).default(''),
  canonicalMotion: motionSampleSchema.nullable().optional(),
  canonicalMotions: z.array(motionSampleSchema).max(ANTI_VANDALISM_POLICY.maxSkeletonsPerSign).optional(),
  initialSynonyms: z.array(z.string().min(1).max(36)).max(4).default([]),
  specialAction: z.enum(['clear_screen_3x', 'backspace_last']).nullable().optional(),
});

export async function GET(request: Request) {
  const { contributor, cookieToSet } = await getOrCreateContributor();
  const { searchParams } = new URL(request.url);

  const query = searchParams.get('q') ?? undefined;
  const status = (searchParams.get('status') as LexiconStatus | 'all' | null) ?? 'all';
  const style = (searchParams.get('style') as SignStyle | 'all' | null) ?? 'all';
  const category = searchParams.get('category') ?? 'all';
  const sort = (searchParams.get('sort') as 'top_votes' | 'newest' | 'disputed' | null) ?? 'top_votes';

  const entries = listLexiconEntries({
    contributorId: contributor.id,
    query,
    status,
    style,
    category,
    sort,
  });

  return attachContributorCookie(
    NextResponse.json({
      contributor,
      sort,
      entries,
    }),
    cookieToSet
  );
}

export async function POST(request: Request) {
  const { contributor, cookieToSet } = await getOrCreateContributor();

  if (contributor.role !== 'curator') {
    const limit = checkAndRecordRateLimit(
      contributor.id,
      'create_entry',
      ANTI_VANDALISM_POLICY.maxEntriesPerHour,
      3600_000
    );
    if (!limit.allowed) {
      return attachContributorCookie(
        NextResponse.json(
          {
            error: `防洗版保護：每小時最多提案 ${ANTI_VANDALISM_POLICY.maxEntriesPerHour} 筆新詞彙，請於 ${limit.retryAfterSec} 秒後再試。`,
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

  const parsed = createLexiconSchema.safeParse(body);
  if (!parsed.success) {
    return attachContributorCookie(
      NextResponse.json(
        { error: '詞彙欄位格式錯誤（本平台僅保存純文字參數與骨架向量，不接受影音檔）。' },
        { status: 400 }
      ),
      cookieToSet
    );
  }

  const termCheck = validateTermContent(parsed.data.term, '詞彙名稱');
  if (!termCheck.ok || !termCheck.sanitized) {
    return attachContributorCookie(
      NextResponse.json({ error: termCheck.reason }, { status: 400 }),
      cookieToSet
    );
  }

  const meaningCheck = validateNoteContent(parsed.data.meaning, 200);
  if (!meaningCheck.ok || !meaningCheck.sanitized) {
    return attachContributorCookie(
      NextResponse.json({ error: meaningCheck.reason ?? '請填寫詞彙定義說明。' }, { status: 400 }),
      cookieToSet
    );
  }

  const incomingMotions = parsed.data.canonicalMotions?.length
    ? parsed.data.canonicalMotions.slice(0, ANTI_VANDALISM_POLICY.maxSkeletonsPerSign)
    : parsed.data.canonicalMotion
      ? [parsed.data.canonicalMotion]
      : [];

  for (const m of incomingMotions) {
    const motionCheck = validateMotionSample(m);
    if (!motionCheck.ok) {
      return attachContributorCookie(
        NextResponse.json({ error: motionCheck.reason }, { status: 400 }),
        cookieToSet
      );
    }
  }

  const db = getDb();
  type DuplicateRow = {
    id: number;
    term: string;
    category: string;
    status: string;
    version: number;
    canonical_motion_json: string | null;
  };

  let duplicate: DuplicateRow | undefined;
  if (parsed.data.targetEntryId) {
    duplicate = db
      .prepare(
        "SELECT id, term, category, status, version, canonical_motion_json FROM lexicon_entries WHERE id = ? AND status != 'archived' LIMIT 1"
      )
      .get(parsed.data.targetEntryId) as DuplicateRow | undefined;
  }
  if (!duplicate) {
    // Prioritize fixed 數字（固定） / 英文（固定） entries first so digits/English always merge into the canonical fixed entry!
    duplicate = db
      .prepare(
        `SELECT id, term, category, status, version, canonical_motion_json
         FROM lexicon_entries
         WHERE LOWER(term) = LOWER(?) AND status != 'archived'
         ORDER BY CASE WHEN category IN ('數字（固定）', '英文（固定）') THEN 0 ELSE 1 END, id ASC
         LIMIT 1`
      )
      .get(termCheck.sanitized) as DuplicateRow | undefined;
  }

  const now = new Date().toISOString();

  if (duplicate) {
    // Smart Merge: instead of rejecting existing words (like fixed digits 0-10 / A-Z or existing TSL terms),
    // append newly recorded skeletons (up to 3 max) + new synonyms directly into the existing lexicon entry!
    const isFixedCatalog =
      duplicate.category === '數字（固定）' || duplicate.category === '英文（固定）';
    if (isFixedCatalog && contributor.role !== 'curator') {
      return attachContributorCookie(
        NextResponse.json(
          {
            error: `「${duplicate.term}」為固定詞條，請先到「台灣手語詞庫」切換詞庫管理員權限（TSL-ADMIN-2026）後再按「發佈詞庫」，即可寫入骨架。`,
            existingEntryId: duplicate.id,
          },
          { status: 403 }
        ),
        cookieToSet
      );
    }

    const currentMotions = parseCanonicalMotions(duplicate.canonical_motion_json);
    const existingIds = new Set(currentMotions.map((m) => m.id));
    const freshMotions = incomingMotions.filter((m) => !existingIds.has(m.id));

    if (freshMotions.length === 0 && parsed.data.initialSynonyms.length === 0) {
      return attachContributorCookie(
        NextResponse.json(
          {
            error: `「${duplicate.term}」已存在於詞庫中（目前 ${currentMotions.length} / 3 組骨架），且沒有新的骨架樣本可新增。`,
            existingEntryId: duplicate.id,
          },
          { status: 409 }
        ),
        cookieToSet
      );
    }

    if (
      freshMotions.length > 0 &&
      currentMotions.length >= ANTI_VANDALISM_POLICY.maxSkeletonsPerSign
    ) {
      return attachContributorCookie(
        NextResponse.json(
          {
            error: `「${duplicate.term}」在詞庫中已達 ${ANTI_VANDALISM_POLICY.maxSkeletonsPerSign} / ${ANTI_VANDALISM_POLICY.maxSkeletonsPerSign} 組骨架上限，請至詞庫刪除舊骨架後再發佈。`,
            existingEntryId: duplicate.id,
          },
          { status: 409 }
        ),
        cookieToSet
      );
    }

    const mergedMotions = [...currentMotions, ...freshMotions].slice(
      0,
      ANTI_VANDALISM_POLICY.maxSkeletonsPerSign
    );
    const nextVersion = duplicate.version + 1;

    db.prepare(
      `UPDATE lexicon_entries
       SET canonical_motion_json = ?, version = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      mergedMotions.length > 0 ? JSON.stringify(mergedMotions) : null,
      nextVersion,
      now,
      duplicate.id
    );

    const synStmt = db.prepare(
      `INSERT OR IGNORE INTO lexicon_synonyms (entry_id, synonym_term, proposed_by, status, created_at)
       VALUES (?, ?, ?, 'active', ?)`
    );
    for (const rawSyn of parsed.data.initialSynonyms) {
      const check = validateTermContent(rawSyn, '近義詞');
      if (check.ok && check.sanitized && check.sanitized !== duplicate.term) {
        synStmt.run(duplicate.id, check.sanitized, contributor.id, now);
      }
    }

    recordAuditLog(
      contributor.id,
      'merge_lexicon_skeleton',
      'entry',
      duplicate.id,
      `將「${duplicate.term}」的新骨架參數同步合併至詞彙庫（目前 ${mergedMotions.length} / 3 組骨架，v${nextVersion}）`
    );

    const entries = listLexiconEntries({ contributorId: contributor.id, sort: 'top_votes' });
    const updated = entries.find((e) => e.id === duplicate.id) ?? null;

    return attachContributorCookie(
      NextResponse.json(
        {
          entry: updated,
          entries,
          message: `已更新詞彙庫「${duplicate.term}」！目前已儲存 ${mergedMotions.length} / 3 組純字符骨架參數。`,
        },
        { status: 200 }
      ),
      cookieToSet
    );
  }

  // Regular members enter community_staging for 7 days pending Curator review; Curator entries publish directly as verified
  const initialStatus = contributor.role === 'curator' ? 'verified' : 'community_staging';
  const expiresAt =
    initialStatus === 'community_staging'
      ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
      : null;

  const insertRes = db
    .prepare(
      `INSERT INTO lexicon_entries (
        term, meaning, category, style, region,
        handshape_note, location_note, movement_note, nmm_note,
        canonical_motion_json, status, creator_id, version, special_action, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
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
      incomingMotions.length > 0 ? JSON.stringify(incomingMotions) : null,
      initialStatus,
      contributor.id,
      parsed.data.specialAction ?? null,
      expiresAt,
      now,
      now
    );

  const entryId = Number(insertRes.lastInsertRowid);

  // Author's initial weighted confirm vote
  db.prepare(
    `INSERT OR IGNORE INTO votes (target_type, target_id, contributor_id, vote_type, reason, weight_snapshot, created_at)
     VALUES ('entry', ?, ?, 'confirm', '提案者自投初始票', ?, ?)`
  ).run(entryId, contributor.id, contributor.trustWeight, now);

  // Optional initial synonyms
  const synStmt = db.prepare(
    `INSERT OR IGNORE INTO lexicon_synonyms (entry_id, synonym_term, proposed_by, status, created_at)
     VALUES (?, ?, ?, 'active', ?)`
  );
  for (const rawSyn of parsed.data.initialSynonyms) {
    const check = validateTermContent(rawSyn, '近義詞');
    if (check.ok && check.sanitized && check.sanitized !== termCheck.sanitized) {
      synStmt.run(entryId, check.sanitized, contributor.id, now);
    }
  }

  // Initial revision snapshot
  db.prepare(
    `INSERT INTO lexicon_revisions (entry_id, version, snapshot_json, editor_id, change_note, created_at)
     VALUES (?, 1, ?, ?, '建立社群沙盒詞彙提案', ?)`
  ).run(
    entryId,
    JSON.stringify({
      term: termCheck.sanitized,
      meaning: meaningCheck.sanitized,
      style: parsed.data.style,
      region: parsed.data.region,
    }),
    contributor.id,
    now
  );

  recordAuditLog(
    contributor.id,
    'create_lexicon_staging',
    'entry',
    entryId,
    `提案新台灣手語詞彙「${termCheck.sanitized}」進入社群沙盒（等待 3 位以上貢獻者共識升級）`
  );

  const entries = listLexiconEntries({ contributorId: contributor.id, sort: 'top_votes' });
  const created = entries.find((e) => e.id === entryId) ?? null;

  const expiryDateStr = expiresAt
    ? new Date(expiresAt).toLocaleDateString('zh-TW', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
    : '';

  return attachContributorCookie(
    NextResponse.json(
      {
        entry: created,
        entries,
        message:
          initialStatus === 'verified'
            ? `詞庫管理員已直接建立並收錄「${termCheck.sanitized}」至正式詞庫。`
            : `「${termCheck.sanitized}」已先上架並保留一週（至 ${expiryDateStr}），經管理員審查通過後將正式收錄進台灣手語詞彙庫！`,
      },
      { status: 201 }
    ),
    cookieToSet
  );
}

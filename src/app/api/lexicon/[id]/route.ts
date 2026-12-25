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

const patchLexiconSchema = z.object({
  term: z.string().min(1).max(36).optional(),
  meaning: z.string().min(1).max(200).optional(),
  style: z.enum(['tsl_natural', 'signed_chinese']).optional(),
  region: z.enum(['general', 'north', 'central', 'south']).optional(),
  handshapeNote: z.string().max(200).optional(),
  locationNote: z.string().max(200).optional(),
  movementNote: z.string().max(200).optional(),
  nmmNote: z.string().max(200).optional(),
  canonicalMotion: motionSampleSchema.optional(),
  appendMotion: motionSampleSchema.optional(),
  replaceMotionIndex: z.number().int().min(0).max(2).optional(),
  replaceMotion: motionSampleSchema.optional(),
  removeMotionIndex: z.number().int().min(0).max(2).optional(),
  canonicalMotions: z.array(motionSampleSchema).max(ANTI_VANDALISM_POLICY.maxSkeletonsPerSign).optional(),
  specialAction: z.enum(['clear_screen_3x', 'backspace_last']).nullable().optional(),
  changeNote: z.string().max(120).default('即時更新手語定義'),
});

export async function PATCH(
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
    const limit = checkAndRecordRateLimit(contributor.id, 'edit_entry', 10, 3600_000);
    if (!limit.allowed) {
      return attachContributorCookie(
        NextResponse.json(
          { error: `防竄改保護：每小時最多修改 10 次詞彙定義，請於 ${limit.retryAfterSec} 秒後再試。` },
          { status: 429 }
        ),
        cookieToSet
      );
    }
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM lexicon_entries WHERE id = ?')
    .get(entryId) as
    | {
        id: number;
        term: string;
        meaning: string;
        category: string;
        style: string;
        region: string;
        handshape_note: string;
        location_note: string;
        movement_note: string;
        nmm_note: string;
        canonical_motion_json: string | null;
        special_action: string | null;
        status: string;
        creator_id: string;
        version: number;
      }
    | undefined;

  if (!existing) {
    return attachContributorCookie(
      NextResponse.json({ error: '找不到該台灣手語詞彙。' }, { status: 404 }),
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

  const parsed = patchLexiconSchema.safeParse(body);
  if (!parsed.success) {
    return attachContributorCookie(
      NextResponse.json({ error: '修改欄位格式不正確。' }, { status: 400 }),
      cookieToSet
    );
  }

  // Fixed Digits & English entries require Curator role to modify or overwrite skeleton
  const isFixedCatalog =
    existing.category === '數字（固定）' || existing.category === '英文（固定）';
  if (isFixedCatalog && contributor.role !== 'curator') {
    return attachContributorCookie(
      NextResponse.json(
        {
          error:
            '防破壞保護：固定「數字（0–10）」與「英文（A–Z）」詞條僅限「詞庫管理員（Curator）」修改或重拍覆蓋。請先切換詞庫管理員權限（預設通行碼 TSL-ADMIN-2026）。',
        },
        { status: 403 }
      ),
      cookieToSet
    );
  }

  // Anti-vandalism guardrail: only Curator can alter special triggers on verified entries
  const wantsSpecialActionChange =
    parsed.data.specialAction !== undefined &&
    parsed.data.specialAction !== (existing.special_action ?? null);
  if (
    wantsSpecialActionChange &&
    existing.status === 'verified' &&
    contributor.role !== 'curator' &&
    existing.creator_id !== contributor.id
  ) {
    return attachContributorCookie(
      NextResponse.json(
        { error: '權限不足：僅詞庫管理員可變更已驗證詞條的特殊功能設定。' },
        { status: 403 }
      ),
      cookieToSet
    );
  }

  // Anti-vandalism guardrail: verified entries cannot have their primary term silently overwritten by low-trust users;
  const wantsTermRename =
    parsed.data.term !== undefined && parsed.data.term.trim() !== existing.term;
  if (
    existing.status === 'verified' &&
    wantsTermRename &&
    contributor.role !== 'curator' &&
    contributor.trustWeight < 2.0 &&
    existing.creator_id !== contributor.id
  ) {
    return attachContributorCookie(
      NextResponse.json(
        {
          error:
            '防破壞保護：已驗證正式詞彙的主名稱受鎖定。請改用「新增近義詞」或投「否定票」透過社群共識更新，高信譽貢獻者才可直接更名。',
        },
        { status: 403 }
      ),
      cookieToSet
    );
  }

  let nextTerm = existing.term;
  if (parsed.data.term !== undefined) {
    const check = validateTermContent(parsed.data.term, '詞彙名稱');
    if (!check.ok || !check.sanitized) {
      return attachContributorCookie(
        NextResponse.json({ error: check.reason }, { status: 400 }),
        cookieToSet
      );
    }
    nextTerm = check.sanitized;
  }

  let nextMeaning = existing.meaning;
  if (parsed.data.meaning !== undefined) {
    const check = validateNoteContent(parsed.data.meaning, 200);
    if (!check.ok || !check.sanitized) {
      return attachContributorCookie(
        NextResponse.json({ error: check.reason }, { status: 400 }),
        cookieToSet
      );
    }
    nextMeaning = check.sanitized;
  }

  const currentMotions = parseCanonicalMotions(existing.canonical_motion_json);
  let nextMotions = [...currentMotions];

  if (parsed.data.replaceMotion && parsed.data.replaceMotionIndex !== undefined) {
    const motionCheck = validateMotionSample(parsed.data.replaceMotion);
    if (!motionCheck.ok) {
      return attachContributorCookie(
        NextResponse.json({ error: motionCheck.reason }, { status: 400 }),
        cookieToSet
      );
    }
    const idx = parsed.data.replaceMotionIndex;
    if (idx < nextMotions.length) {
      nextMotions[idx] = parsed.data.replaceMotion;
    } else if (nextMotions.length < ANTI_VANDALISM_POLICY.maxSkeletonsPerSign) {
      nextMotions.push(parsed.data.replaceMotion);
    }
  } else if (parsed.data.appendMotion) {
    const motionCheck = validateMotionSample(parsed.data.appendMotion);
    if (!motionCheck.ok) {
      return attachContributorCookie(
        NextResponse.json({ error: motionCheck.reason }, { status: 400 }),
        cookieToSet
      );
    }
    if (nextMotions.length >= ANTI_VANDALISM_POLICY.maxSkeletonsPerSign) {
      return attachContributorCookie(
        NextResponse.json(
          {
            error: `「${existing.term}」已達骨架數量上限（最多 ${ANTI_VANDALISM_POLICY.maxSkeletonsPerSign} 個骨架），請先刪除其中一個再新增。`,
          },
          { status: 400 }
        ),
        cookieToSet
      );
    }
    nextMotions.push(parsed.data.appendMotion);
  } else if (parsed.data.removeMotionIndex !== undefined) {
    if (
      parsed.data.removeMotionIndex >= 0 &&
      parsed.data.removeMotionIndex < nextMotions.length
    ) {
      nextMotions.splice(parsed.data.removeMotionIndex, 1);
    }
  } else if (parsed.data.canonicalMotions !== undefined) {
    for (const m of parsed.data.canonicalMotions) {
      const motionCheck = validateMotionSample(m);
      if (!motionCheck.ok) {
        return attachContributorCookie(
          NextResponse.json({ error: motionCheck.reason }, { status: 400 }),
          cookieToSet
        );
      }
    }
    nextMotions = parsed.data.canonicalMotions.slice(0, ANTI_VANDALISM_POLICY.maxSkeletonsPerSign);
  } else if (parsed.data.canonicalMotion) {
    const motionCheck = validateMotionSample(parsed.data.canonicalMotion);
    if (!motionCheck.ok) {
      return attachContributorCookie(
        NextResponse.json({ error: motionCheck.reason }, { status: 400 }),
        cookieToSet
      );
    }
    if (nextMotions.length < ANTI_VANDALISM_POLICY.maxSkeletonsPerSign) {
      nextMotions.push(parsed.data.canonicalMotion);
    } else {
      nextMotions = [...nextMotions.slice(1), parsed.data.canonicalMotion];
    }
  }

  const nextVersion = existing.version + 1;
  const now = new Date().toISOString();

  // Save previous revision snapshot for rollback safety
  db.prepare(
    `INSERT INTO lexicon_revisions (entry_id, version, snapshot_json, editor_id, change_note, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    entryId,
    existing.version,
    JSON.stringify({
      term: existing.term,
      meaning: existing.meaning,
      style: existing.style,
      region: existing.region,
      handshapeNote: existing.handshape_note,
      locationNote: existing.location_note,
      movementNote: existing.movement_note,
      nmmNote: existing.nmm_note,
      skeletonCount: currentMotions.length,
    }),
    contributor.id,
    parsed.data.changeNote,
    now
  );

  const nextSpecialAction =
    parsed.data.specialAction !== undefined
      ? parsed.data.specialAction
      : existing.special_action;

  db.prepare(
    `UPDATE lexicon_entries SET
      term = ?,
      meaning = ?,
      style = ?,
      region = ?,
      handshape_note = ?,
      location_note = ?,
      movement_note = ?,
      nmm_note = ?,
      canonical_motion_json = ?,
      special_action = ?,
      version = ?,
      updated_at = ?
     WHERE id = ?`
  ).run(
    nextTerm,
    nextMeaning,
    parsed.data.style ?? existing.style,
    parsed.data.region ?? existing.region,
    parsed.data.handshapeNote?.trim() ?? existing.handshape_note,
    parsed.data.locationNote?.trim() ?? existing.location_note,
    parsed.data.movementNote?.trim() ?? existing.movement_note,
    parsed.data.nmmNote?.trim() ?? existing.nmm_note,
    nextMotions.length > 0 ? JSON.stringify(nextMotions) : null,
    nextSpecialAction,
    nextVersion,
    now,
    entryId
  );

  recordAuditLog(
    contributor.id,
    'edit_lexicon',
    'entry',
    entryId,
    `更新詞條「${nextTerm}」至 v${nextVersion}（${parsed.data.changeNote}；已保留舊版快照）`
  );

  const entries = listLexiconEntries({ contributorId: contributor.id, sort: 'top_votes' });
  const updated = entries.find((e) => e.id === entryId) ?? null;

  return attachContributorCookie(NextResponse.json({ entry: updated, entries }), cookieToSet);
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const entryId = Number(rawId);
  const { contributor, cookieToSet } = await getOrCreateContributor();

  if (contributor.role !== 'curator') {
    return attachContributorCookie(
      NextResponse.json(
        { error: '權限不足：僅「詞庫管理員（Curator）」角色可刪除台灣手語詞彙庫中的詞條。' },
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

  const db = getDb();
  const existing = db
    .prepare('SELECT id, term, meaning, status, version FROM lexicon_entries WHERE id = ?')
    .get(entryId) as
    | { id: number; term: string; meaning: string; status: string; version: number }
    | undefined;

  if (!existing) {
    return attachContributorCookie(
      NextResponse.json({ error: '找不到該台灣手語詞彙。' }, { status: 404 }),
      cookieToSet
    );
  }

  // Clean linked references & votes, then delete entry (synonyms & revisions cascade)
  db.prepare('UPDATE personal_slots SET linked_lexicon_id = NULL WHERE linked_lexicon_id = ?').run(
    entryId
  );
  db.prepare(
    `DELETE FROM votes
     WHERE (target_type = 'entry' AND target_id = ?)
        OR (target_type = 'synonym' AND target_id IN (SELECT id FROM lexicon_synonyms WHERE entry_id = ?))`
  ).run(entryId, entryId);
  db.prepare('DELETE FROM lexicon_entries WHERE id = ?').run(entryId);

  recordAuditLog(
    contributor.id,
    'curator_delete_entry',
    'entry',
    entryId,
    `詞庫管理員刪除詞條「${existing.term}」（原狀態：${existing.status}，v${existing.version}）`
  );

  const entries = listLexiconEntries({ contributorId: contributor.id, sort: 'top_votes' });
  return attachContributorCookie(
    NextResponse.json({
      message: `已由詞庫管理員刪除詞條「${existing.term}」，並寫入審計日誌。`,
      entries,
    }),
    cookieToSet
  );
}

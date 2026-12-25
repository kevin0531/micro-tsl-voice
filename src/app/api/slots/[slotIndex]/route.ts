import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkAndRecordRateLimit, getDb, listPersonalSlots, recordAuditLog } from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';
import {
  ANTI_VANDALISM_POLICY,
  validateMotionSample,
  validateNoteContent,
  validateTermContent,
} from '@/lib/security/anti-vandalism';
import { motionSampleSchema } from '@/lib/ingestion/schema';

const upsertSlotSchema = z.object({
  term: z.string().min(1).max(36).optional(),
  terms: z.array(z.string().min(1).max(36)).min(1).max(5).optional(),
  meaning: z.string().max(200).default(''),
  style: z.enum(['tsl_natural', 'signed_chinese']).default('tsl_natural'),
  region: z.enum(['general', 'north', 'central', 'south']).default('general'),
  nmmHint: z.string().max(140).default(''),
  samples: z.array(motionSampleSchema).max(ANTI_VANDALISM_POLICY.maxSkeletonsPerSign).default([]),
  linkedLexiconId: z.number().int().positive().nullable().optional(),
});

function parseSlotIndex(raw: string): number | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 500) {
    return null;
  }
  return n;
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ slotIndex: string }> }
) {
  const { slotIndex: rawIndex } = await context.params;
  const slotIndex = parseSlotIndex(rawIndex);
  const { contributor, cookieToSet } = await getOrCreateContributor();

  if (slotIndex === null) {
    return attachContributorCookie(
      NextResponse.json(
        { error: '無效的手語編號（須為 1～500 的整數）。' },
        { status: 400 }
      ),
      cookieToSet
    );
  }

  if (contributor.role !== 'curator') {
    const limit = checkAndRecordRateLimit(contributor.id, 'upsert_slot', 60, 3600_000);
    if (!limit.allowed) {
      return attachContributorCookie(
        NextResponse.json(
          { error: `個人手語儲存過於頻繁，請於 ${limit.retryAfterSec} 秒後再試。` },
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

  const parsed = upsertSlotSchema.safeParse(body);
  if (!parsed.success) {
    return attachContributorCookie(
      NextResponse.json(
        {
          error:
            '詞彙或骨架參數格式不符：單一手語最多定義 5 個不同詞彙，且僅接受純字符參數、不存影音檔。',
        },
        { status: 400 }
      ),
      cookieToSet
    );
  }

  const rawTermsList =
    parsed.data.terms && parsed.data.terms.length > 0
      ? parsed.data.terms
      : parsed.data.term
        ? [parsed.data.term]
        : [];

  if (rawTermsList.length === 0) {
    return attachContributorCookie(
      NextResponse.json({ error: '請至少為這個手語動作定義 1 個詞彙。' }, { status: 400 }),
      cookieToSet
    );
  }

  if (rawTermsList.length > ANTI_VANDALISM_POLICY.maxTermsPerSign) {
    return attachContributorCookie(
      NextResponse.json(
        { error: `單一手語動作最多可定義 ${ANTI_VANDALISM_POLICY.maxTermsPerSign} 個不同詞彙。` },
        { status: 400 }
      ),
      cookieToSet
    );
  }

  const sanitizedTerms: string[] = [];
  const seen = new Set<string>();
  for (const rawT of rawTermsList) {
    const check = validateTermContent(rawT, '詞彙');
    if (!check.ok || !check.sanitized) {
      return attachContributorCookie(
        NextResponse.json({ error: check.reason }, { status: 400 }),
        cookieToSet
      );
    }
    const lower = check.sanitized.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      sanitizedTerms.push(check.sanitized);
    }
  }

  const primaryTerm = sanitizedTerms[0];

  const meaningCheck = validateNoteContent(parsed.data.meaning, 200);
  if (!meaningCheck.ok) {
    return attachContributorCookie(
      NextResponse.json({ error: meaningCheck.reason }, { status: 400 }),
      cookieToSet
    );
  }

  const nmmCheck = validateNoteContent(parsed.data.nmmHint, 140);
  if (!nmmCheck.ok) {
    return attachContributorCookie(
      NextResponse.json({ error: nmmCheck.reason }, { status: 400 }),
      cookieToSet
    );
  }

  for (const sample of parsed.data.samples) {
    const sampleCheck = validateMotionSample(sample);
    if (!sampleCheck.ok) {
      return attachContributorCookie(
        NextResponse.json({ error: sampleCheck.reason }, { status: 400 }),
        cookieToSet
      );
    }
  }

  const db = getDb();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO personal_slots (
      contributor_id, slot_index, term, terms_json, meaning, style, region, nmm_hint, samples_json, linked_lexicon_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(contributor_id, slot_index) DO UPDATE SET
      term = excluded.term,
      terms_json = excluded.terms_json,
      meaning = excluded.meaning,
      style = excluded.style,
      region = excluded.region,
      nmm_hint = excluded.nmm_hint,
      samples_json = excluded.samples_json,
      linked_lexicon_id = excluded.linked_lexicon_id,
      updated_at = excluded.updated_at`
  ).run(
    contributor.id,
    slotIndex,
    primaryTerm,
    JSON.stringify(sanitizedTerms),
    meaningCheck.sanitized ?? '',
    parsed.data.style,
    parsed.data.region,
    nmmCheck.sanitized ?? '',
    JSON.stringify(parsed.data.samples),
    parsed.data.linkedLexiconId ?? null,
    now
  );

  recordAuditLog(
    contributor.id,
    'slot_update',
    'slot',
    slotIndex,
    `更新自訂手語 #${slotIndex}：定義 ${sanitizedTerms.length} 個詞彙「${sanitizedTerms.join(' / ')}」（${parsed.data.samples.length} 筆純字符骨架樣本）`
  );

  const slots = listPersonalSlots(contributor.id);
  return attachContributorCookie(NextResponse.json({ slots }), cookieToSet);
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ slotIndex: string }> }
) {
  const { slotIndex: rawIndex } = await context.params;
  const slotIndex = parseSlotIndex(rawIndex);
  const { contributor, cookieToSet } = await getOrCreateContributor();

  if (slotIndex === null) {
    return attachContributorCookie(
      NextResponse.json({ error: '無效的手語編號。' }, { status: 400 }),
      cookieToSet
    );
  }

  const db = getDb();
  db.prepare('DELETE FROM personal_slots WHERE contributor_id = ? AND slot_index = ?').run(
    contributor.id,
    slotIndex
  );

  const slots = listPersonalSlots(contributor.id);
  return attachContributorCookie(NextResponse.json({ slots }), cookieToSet);
}

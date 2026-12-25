import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkAndRecordRateLimit, getContributorById, getDb, recordAuditLog } from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';

const roleSchema = z.object({
  role: z.enum(['member', 'curator']),
  passcode: z.string().max(64).optional(),
});

function getExpectedPasscode(): string {
  return process.env.CURATOR_PASSCODE?.trim() || 'TSL-ADMIN-2026';
}

function timingSafeMatch(input: string, expected: string): boolean {
  const hashA = crypto.createHash('sha256').update(input).digest();
  const hashB = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export async function POST(request: Request) {
  const { contributor, cookieToSet } = await getOrCreateContributor();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return attachContributorCookie(
      NextResponse.json({ error: '無效的 JSON 內容。' }, { status: 400 }),
      cookieToSet
    );
  }

  const parsed = roleSchema.safeParse(body);
  if (!parsed.success) {
    return attachContributorCookie(
      NextResponse.json({ error: '角色參數不正確。' }, { status: 400 }),
      cookieToSet
    );
  }

  const db = getDb();

  if (parsed.data.role === 'curator') {
    const attemptLimit = checkAndRecordRateLimit(contributor.id, 'curator_auth', 8, 15 * 60_000);
    if (!attemptLimit.allowed) {
      return attachContributorCookie(
        NextResponse.json(
          { error: `嘗試次數過多，請於 ${attemptLimit.retryAfterSec} 秒後再試。` },
          { status: 429 }
        ),
        cookieToSet
      );
    }

    const provided = (parsed.data.passcode ?? '').trim();
    const expected = getExpectedPasscode();
    if (!timingSafeMatch(provided, expected)) {
      const hasCustomEnv = Boolean(process.env.CURATOR_PASSCODE?.trim());
      return attachContributorCookie(
        NextResponse.json(
          {
            error: hasCustomEnv
              ? '管理員通行碼不正確，請重新確認。'
              : '管理員通行碼不正確（本機預設通行碼為 TSL-ADMIN-2026）。',
          },
          { status: 403 }
        ),
        cookieToSet
      );
    }

    db.prepare(
      `UPDATE contributors
       SET role = 'curator',
           trust_score = MAX(trust_score, 85),
           trust_weight = 1.5
       WHERE id = ?`
    ).run(contributor.id);

    recordAuditLog(
      contributor.id,
      'role_grant_curator',
      'contributor',
      null,
      `${contributor.displayName} 已啟用「詞庫管理員（Curator）」權限（可管理與刪除詞彙庫詞條）`
    );
  } else {
    db.prepare("UPDATE contributors SET role = 'member' WHERE id = ?").run(contributor.id);
    recordAuditLog(
      contributor.id,
      'role_revoke_curator',
      'contributor',
      null,
      `${contributor.displayName} 已切換回「一般成員」權限`
    );
  }

  const updated = getContributorById(contributor.id) ?? contributor;
  return attachContributorCookie(
    NextResponse.json({
      contributor: updated,
      message:
        updated.role === 'curator'
          ? '已切換為「詞庫管理員」角色：現在可刪除台灣手語詞彙庫中的詞條，所有刪除皆會留下審計紀錄。'
          : '已切回「一般成員」角色。',
    }),
    cookieToSet
  );
}

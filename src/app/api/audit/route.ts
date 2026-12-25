import { NextResponse } from 'next/server';
import { listAuditLogs, listExternalSources } from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';
import { ANTI_VANDALISM_POLICY } from '@/lib/security/anti-vandalism';

export async function GET() {
  const { contributor, cookieToSet } = await getOrCreateContributor();
  if (contributor.role !== 'curator') {
    return attachContributorCookie(
      NextResponse.json(
        { error: '權限不足：僅「詞庫管理員（Curator）」可檢視防破壞審計日誌與匯入管理。' },
        { status: 403 }
      ),
      cookieToSet
    );
  }
  const logs = listAuditLogs(40);
  const sources = listExternalSources();

  return attachContributorCookie(
    NextResponse.json({
      contributor,
      policy: ANTI_VANDALISM_POLICY,
      logs,
      sources,
    }),
    cookieToSet
  );
}

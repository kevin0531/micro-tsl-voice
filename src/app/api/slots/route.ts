import { NextResponse } from 'next/server';
import { getDb, listPersonalSlots } from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';
import { ANTI_VANDALISM_POLICY } from '@/lib/security/anti-vandalism';

export async function GET() {
  const { contributor, cookieToSet } = await getOrCreateContributor();
  const slots = listPersonalSlots(contributor.id);

  // Also compute next available sign index for convenient creation
  const db = getDb();
  const maxRow = db
    .prepare('SELECT COALESCE(MAX(slot_index), 0) as m FROM personal_slots WHERE contributor_id = ?')
    .get(contributor.id) as { m: number };

  return attachContributorCookie(
    NextResponse.json({
      contributor,
      maxTermsPerSign: ANTI_VANDALISM_POLICY.maxTermsPerSign,
      nextSlotIndex: maxRow.m + 1,
      slots,
    }),
    cookieToSet
  );
}

import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { getContributorById, getDb } from '@/lib/db';
import type { ContributorProfile } from '@/types/sign';

const COOKIE_NAME = 'tsl_contributor';

function getSecret(): string {
  return process.env.COOKIE_SECRET || 'dev-tsl-cookie-secret-change-in-prod';
}

export function signContributorId(id: string): string {
  const mac = crypto.createHmac('sha256', getSecret()).update(id).digest('hex').slice(0, 24);
  return `${id}.${mac}`;
}

export function verifySignedContributorId(cookieValue: string | undefined): string | null {
  if (!cookieValue) return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;
  const [id, providedMac] = parts;
  if (!id || !providedMac) return null;
  const expected = crypto.createHmac('sha256', getSecret()).update(id).digest('hex').slice(0, 24);
  const a = Buffer.from(providedMac);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return null;
  if (!crypto.timingSafeEqual(a, b)) return null;
  return id;
}

export async function getOrCreateContributor(): Promise<{
  contributor: ContributorProfile;
  cookieToSet: string | null;
}> {
  const cookieStore = await cookies();
  const existingSigned = cookieStore.get(COOKIE_NAME)?.value;
  const verifiedId = verifySignedContributorId(existingSigned);

  if (verifiedId) {
    const profile = getContributorById(verifiedId);
    if (profile) {
      return { contributor: profile, cookieToSet: null };
    }
  }

  const newId = `usr-${crypto.randomBytes(6).toString('hex')}`;
  const shortTag = newId.slice(-4).toUpperCase();
  const displayName = `手語夥伴 ${shortTag}`;
  const now = new Date().toISOString();

  const db = getDb();
  db.prepare(
    `INSERT INTO contributors (id, display_name, role, trust_score, trust_weight, status, created_at)
     VALUES (?, ?, 'member', 10, 1.0, 'active', ?)`
  ).run(newId, displayName, now);

  const profile: ContributorProfile = {
    id: newId,
    displayName,
    role: 'member',
    trustScore: 10,
    trustWeight: 1.0,
    status: 'active',
    createdAt: now,
  };

  return {
    contributor: profile,
    cookieToSet: signContributorId(newId),
  };
}

export function attachContributorCookie<T extends Response>(
  response: T,
  signedValue: string | null
): T {
  if (!signedValue) return response;
  const secureFlag = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.headers.append(
    'Set-Cookie',
    `${COOKIE_NAME}=${signedValue}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secureFlag}`
  );
  return response;
}

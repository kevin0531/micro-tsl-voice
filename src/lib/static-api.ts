'use client';

import { composeTslLocally } from '@/lib/ai/tsl-rule-composer';
import {
  ANTI_VANDALISM_POLICY,
  validateNoteContent,
  validateTermContent,
} from '@/lib/security/anti-vandalism';
import type {
  AuditLogItem,
  ComposeRequest,
  ContributorProfile,
  ExternalSource,
  LexiconEntry,
  MotionSample,
  PersonalSlot,
  SpecialAction,
} from '@/types/sign';

const STORAGE_KEYS = {
  entries: 'tsl_ghpages_entries_v2',
  slots: 'tsl_ghpages_slots_v1',
  contributor: 'tsl_ghpages_contributor_v1',
  logs: 'tsl_ghpages_logs_v1',
} as const;

let installed = false;

export function isStaticExportMode(): boolean {
  return process.env.NEXT_PUBLIC_STATIC_EXPORT === '1';
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors in static demo mode
  }
}

function defaultContributor(): ContributorProfile {
  return {
    id: 'local-browser-user',
    displayName: '手語夥伴（本機）',
    role: 'member',
    trustScore: 15,
    trustWeight: 1.0,
    status: 'active',
    createdAt: new Date().toISOString(),
  };
}

function defaultSources(): ExternalSource[] {
  return [
    {
      id: 1,
      name: '本機影片骨架分析器',
      baseUrl: 'local://video-landmark-analyzer',
      licenseNote: '在瀏覽器端抽離 24 幀匿名骨架向量，不留存影音檔',
      complianceStatus: 'local_prototype',
      importedCount: 47,
      createdAt: new Date().toISOString(),
    },
    {
      id: 2,
      name: '台灣手語線上教學辭典（白名單參考）',
      baseUrl: 'https://tsl.ccu.edu.tw/',
      licenseNote: '僅萃取公開教學詞條之骨架特徵與文字說明',
      complianceStatus: 'pending_review',
      importedCount: 0,
      createdAt: new Date().toISOString(),
    },
  ];
}

function sortEntries(entries: LexiconEntry[], sort = 'top_votes'): LexiconEntry[] {
  const list = [...entries].filter((e) => e.status !== 'archived');
  for (const e of list) {
    e.synonyms.sort((a, b) => b.netScore - a.netScore || a.id - b.id);
    const topSyn = e.synonyms[0];
    e.topDisplayTerm = topSyn && topSyn.netScore > e.netScore ? topSyn.synonymTerm : e.term;
  }
  if (sort === 'newest') {
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  } else if (sort === 'disputed') {
    list.sort((a, b) => b.weightedRejectVotes - a.weightedRejectVotes || a.netScore - b.netScore);
  } else {
    list.sort((a, b) => b.netScore - a.netScore || b.weightedConfirmVotes - a.weightedConfirmVotes || a.id - b.id);
  }
  return list;
}

function appendLog(action: string, targetType: string, targetId: number | null, summary: string): void {
  const contributor = readJson<ContributorProfile>(STORAGE_KEYS.contributor, defaultContributor());
  const logs = readJson<AuditLogItem[]>(STORAGE_KEYS.logs, []);
  logs.unshift({
    id: Date.now(),
    actorId: contributor.id,
    actorName: contributor.displayName,
    action,
    targetType,
    targetId,
    summary,
    createdAt: new Date().toISOString(),
  });
  writeJson(STORAGE_KEYS.logs, logs.slice(0, 50));
}

export function installStaticApiFallback(initialEntries: LexiconEntry[]): void {
  if (!isStaticExportMode() || typeof window === 'undefined' || installed) return;
  installed = true;

  const basePath = process.env.NEXT_PUBLIC_BASE_PATH?.trim() || '';
  const origFetch = window.fetch.bind(window);
  let snapshotPromise: Promise<LexiconEntry[]> | null = null;
  let memoryEntries: LexiconEntry[] | null = null;

  const saveEntries = (next: LexiconEntry[]) => {
    memoryEntries = next;
    writeJson(STORAGE_KEYS.entries, next);
  };

  const ensureEntriesLoaded = async (): Promise<LexiconEntry[]> => {
    if (memoryEntries && memoryEntries.length > 0) return memoryEntries;
    const cached = readJson<LexiconEntry[] | null>(STORAGE_KEYS.entries, null);
    if (cached && cached.length > 0) {
      memoryEntries = cached;
      return cached;
    }
    if (initialEntries.length > 0) {
      saveEntries(initialEntries);
      return initialEntries;
    }
    if (!snapshotPromise) {
      snapshotPromise = origFetch(`${basePath}/data/lexicon-snapshot.json`)
        .then((r) => (r.ok ? (r.json() as Promise<LexiconEntry[]>) : []))
        .then((data) => {
          if (data.length > 0) saveEntries(data);
          return data;
        })
        .catch(() => []);
    }
    return snapshotPromise;
  };

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // Only intercept relative /api/... calls; pass CDN / MediaPipe / external URLs straight through!
    if (!rawUrl.startsWith('/api/')) {
      return origFetch(input, init);
    }

    const url = new URL(rawUrl, window.location.origin);
    const pathname = url.pathname;
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: Record<string, unknown> = {};
    if (init?.body && typeof init.body === 'string') {
      try {
        body = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        body = {};
      }
    }

    const contributor = readJson<ContributorProfile>(STORAGE_KEYS.contributor, defaultContributor());
    const entries = await ensureEntriesLoaded();
    const slots = readJson<PersonalSlot[]>(STORAGE_KEYS.slots, []);
    const now = new Date().toISOString();

    // POST /api/compose (0-token local TSL grammar engine)
    if (pathname === '/api/compose' && method === 'POST') {
      const res = composeTslLocally(body as unknown as ComposeRequest);
      return jsonResponse(res);
    }

    // POST /api/role
    if (pathname === '/api/role' && method === 'POST') {
      const role = body.role === 'curator' ? 'curator' : 'member';
      if (role === 'curator') {
        const passcode = String(body.passcode ?? '').trim();
        if (passcode !== 'TSL-ADMIN-2026') {
          return jsonResponse({ error: '管理員通行碼不正確（預設通行碼為 TSL-ADMIN-2026）。' }, 403);
        }
      }
      const updated: ContributorProfile = {
        ...contributor,
        role,
        trustScore: role === 'curator' ? Math.max(contributor.trustScore, 85) : contributor.trustScore,
        trustWeight: role === 'curator' ? 1.5 : 1.0,
      };
      writeJson(STORAGE_KEYS.contributor, updated);
      appendLog('role_switch', 'contributor', null, `切換角色為 ${role === 'curator' ? '詞庫管理員' : '一般成員'}`);
      return jsonResponse({
        contributor: updated,
        message:
          role === 'curator'
            ? '已切換為「詞庫管理員」角色（靜態展示版設定存於本機瀏覽器）。'
            : '已切回「一般成員」角色。',
      });
    }

    // GET /api/audit
    if (pathname === '/api/audit' && method === 'GET') {
      if (contributor.role !== 'curator') {
        return jsonResponse({ error: '僅詞庫管理員可檢視後台紀錄。' }, 403);
      }
      return jsonResponse({
        contributor,
        policy: ANTI_VANDALISM_POLICY,
        logs: readJson<AuditLogItem[]>(STORAGE_KEYS.logs, []),
        sources: defaultSources(),
      });
    }

    // GET / POST /api/ingestion
    if (pathname === '/api/ingestion') {
      if (contributor.role !== 'curator') {
        return jsonResponse({ error: '僅詞庫管理員可存取匯入管理。' }, 403);
      }
      if (method === 'GET') {
        return jsonResponse({ contributor, sources: defaultSources() });
      }
      if (method === 'POST') {
        const nextId = entries.reduce((m, e) => Math.max(m, e.id), 0) + 1;
        const motion = body.canonicalMotion as MotionSample | null;
        const newEntry: LexiconEntry = {
          id: nextId,
          term: String(body.term ?? '').trim(),
          meaning: String(body.meaning ?? '').trim(),
          category: String(body.category ?? '日常對話'),
          style: 'tsl_natural',
          region: 'general',
          handshapeNote: String(body.handshapeNote ?? ''),
          locationNote: String(body.locationNote ?? ''),
          movementNote: String(body.movementNote ?? ''),
          nmmNote: String(body.nmmNote ?? ''),
          canonicalMotion: motion ?? null,
          canonicalMotions: motion ? [motion] : [],
          status: 'community_staging',
          creatorId: contributor.id,
          version: 1,
          sourceId: Number(body.sourceId ?? 1),
          weightedConfirmVotes: 1,
          weightedRejectVotes: 0,
          netScore: 1,
          uniqueConfirmVoters: 1,
          uniqueRejectVoters: 0,
          totalVotes: 1,
          synonyms: [],
          topDisplayTerm: String(body.term ?? '').trim(),
          userVote: 'confirm',
          specialAction: null,
          expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          daysRemaining: 7,
          createdAt: now,
          updatedAt: now,
        };
        const updated = sortEntries([newEntry, ...entries]);
        saveEntries(updated);
        appendLog('ingest_skeleton', 'entry', nextId, `匯入外部骨架詞條「${newEntry.term}」`);
        return jsonResponse({ entry: newEntry, entries: updated, message: `已匯入「${newEntry.term}」至待審查清單。` }, 201);
      }
    }

    // GET /api/slots
    if (pathname === '/api/slots' && method === 'GET') {
      return jsonResponse({ contributor, slots });
    }

    // PUT / DELETE /api/slots/:slotIndex
    const slotMatch = pathname.match(/^\/api\/slots\/(\d+)$/);
    if (slotMatch) {
      const slotIndex = Number(slotMatch[1]);
      if (method === 'PUT') {
        const terms = Array.isArray(body.terms) && body.terms.length > 0
          ? (body.terms as string[]).map((t) => t.trim()).filter(Boolean).slice(0, 5)
          : [String(body.term ?? '').trim()].filter(Boolean);
        if (terms.length === 0) {
          return jsonResponse({ error: '請至少填寫 1 個詞彙名稱。' }, 400);
        }
        const nextSlot: PersonalSlot = {
          id: slotIndex,
          contributorId: contributor.id,
          slotIndex,
          term: terms[0],
          terms,
          meaning: String(body.meaning ?? ''),
          style: 'tsl_natural',
          region: (body.region as PersonalSlot['region']) ?? 'general',
          nmmHint: String(body.nmmHint ?? ''),
          samples: ((body.samples as MotionSample[]) ?? []).slice(0, 3),
          linkedLexiconId: typeof body.linkedLexiconId === 'number' ? body.linkedLexiconId : null,
          updatedAt: now,
        };
        const nextSlots = [...slots.filter((s) => s.slotIndex !== slotIndex), nextSlot].sort(
          (a, b) => a.slotIndex - b.slotIndex
        );
        writeJson(STORAGE_KEYS.slots, nextSlots);
        return jsonResponse({ slot: nextSlot, slots: nextSlots });
      }
      if (method === 'DELETE') {
        const nextSlots = slots.filter((s) => s.slotIndex !== slotIndex);
        writeJson(STORAGE_KEYS.slots, nextSlots);
        return jsonResponse({ slots: nextSlots });
      }
    }

    // GET / POST /api/lexicon
    if (pathname === '/api/lexicon') {
      if (method === 'GET') {
        const sort = url.searchParams.get('sort') ?? 'top_votes';
        return jsonResponse({ contributor, sort, entries: sortEntries(entries, sort) });
      }
      if (method === 'POST') {
        const termCheck = validateTermContent(String(body.term ?? ''), '詞彙名稱');
        if (!termCheck.ok || !termCheck.sanitized) {
          return jsonResponse({ error: termCheck.reason ?? '請填寫有效的詞彙名稱。' }, 400);
        }
        const meaningCheck = validateNoteContent(String(body.meaning ?? ''), 200);
        if (!meaningCheck.ok || !meaningCheck.sanitized) {
          return jsonResponse({ error: meaningCheck.reason ?? '請填寫詞彙定義說明。' }, 400);
        }
        const term = termCheck.sanitized;
        const meaning = meaningCheck.sanitized;
        const incomingMotions = Array.isArray(body.canonicalMotions)
          ? (body.canonicalMotions as MotionSample[]).slice(0, 3)
          : body.canonicalMotion
            ? [body.canonicalMotion as MotionSample]
            : [];
        const targetId = typeof body.targetEntryId === 'number' ? body.targetEntryId : null;
        const dup =
          (targetId ? entries.find((e) => e.id === targetId) : undefined) ??
          entries.find((e) => e.term === term);

        if (dup) {
          const merged = [...(dup.canonicalMotions ?? []), ...incomingMotions].slice(0, 3);
          dup.canonicalMotions = merged;
          dup.canonicalMotion = merged[0] ?? null;
          dup.version += 1;
          dup.updatedAt = now;
          const updated = sortEntries(entries);
          saveEntries(updated);
          return jsonResponse({
            entry: dup,
            entries: updated,
            message: `已更新詞彙庫「${dup.term}」（目前 ${merged.length} / 3 組骨架）。`,
          });
        }

        const nextId = entries.reduce((m, e) => Math.max(m, e.id), 0) + 1;
        const isCurator = contributor.role === 'curator';
        const newEntry: LexiconEntry = {
          id: nextId,
          term,
          meaning,
          category: String(body.category ?? '日常對話'),
          style: 'tsl_natural',
          region: (body.region as LexiconEntry['region']) ?? 'general',
          handshapeNote: String(body.handshapeNote ?? ''),
          locationNote: String(body.locationNote ?? ''),
          movementNote: String(body.movementNote ?? ''),
          nmmNote: String(body.nmmNote ?? ''),
          canonicalMotion: incomingMotions[0] ?? null,
          canonicalMotions: incomingMotions,
          status: isCurator ? 'verified' : 'community_staging',
          creatorId: contributor.id,
          version: 1,
          sourceId: null,
          weightedConfirmVotes: 1,
          weightedRejectVotes: 0,
          netScore: 1,
          uniqueConfirmVoters: 1,
          uniqueRejectVoters: 0,
          totalVotes: 1,
          synonyms: [],
          topDisplayTerm: term,
          userVote: 'confirm',
          specialAction:
            body.specialAction === 'clear_screen_3x' || body.specialAction === 'backspace_last'
              ? (body.specialAction as SpecialAction)
              : null,
          expiresAt: isCurator ? null : new Date(Date.now() + 7 * 86_400_000).toISOString(),
          daysRemaining: isCurator ? null : 7,
          createdAt: now,
          updatedAt: now,
        };
        const updated = sortEntries([newEntry, ...entries]);
        saveEntries(updated);
        return jsonResponse(
          {
            entry: newEntry,
            entries: updated,
            message: isCurator
              ? `已直接收錄「${term}」進台灣手語詞彙庫。`
              : `已上架「${term}」，保留 7 天待管理員審查。`,
          },
          201
        );
      }
    }

    // POST /api/lexicon/:id/review
    const reviewMatch = pathname.match(/^\/api\/lexicon\/(\d+)\/review$/);
    if (reviewMatch && method === 'POST') {
      if (contributor.role !== 'curator') {
        return jsonResponse({ error: '僅詞庫管理員可審查。' }, 403);
      }
      const id = Number(reviewMatch[1]);
      const target = entries.find((e) => e.id === id);
      if (!target) return jsonResponse({ error: '找不到該詞彙。' }, 404);
      const action = String(body.action ?? '');
      if (action === 'approve') {
        target.status = 'verified';
        target.expiresAt = null;
        target.daysRemaining = null;
      } else if (action === 'reject') {
        target.status = 'archived';
      } else if (action === 'extend_7d') {
        target.status = 'community_staging';
        target.expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
        target.daysRemaining = 7;
      }
      target.updatedAt = now;
      const updated = sortEntries(entries);
      saveEntries(updated);
      return jsonResponse({ entries: updated, message: `已完成「${target.term}」審查操作。` });
    }

    // POST /api/lexicon/:id/synonyms
    const synMatch = pathname.match(/^\/api\/lexicon\/(\d+)\/synonyms$/);
    if (synMatch && method === 'POST') {
      const id = Number(synMatch[1]);
      const target = entries.find((e) => e.id === id);
      if (!target) return jsonResponse({ error: '找不到目標詞彙。' }, 404);
      const synCheck = validateTermContent(String(body.synonymTerm ?? ''), '近義詞');
      if (!synCheck.ok || !synCheck.sanitized || synCheck.sanitized === target.term) {
        return jsonResponse({ error: synCheck.reason ?? '請輸入與主詞不同的近義詞。' }, 400);
      }
      const synTerm = synCheck.sanitized;
      target.synonyms.push({
        id: Date.now(),
        entryId: id,
        synonymTerm: synTerm,
        proposedBy: contributor.id,
        weightedUpvotes: 1,
        weightedDownvotes: 0,
        netScore: 1,
        status: 'active',
        userVote: 'synonym_up',
        createdAt: now,
      });
      const updated = sortEntries(entries);
      saveEntries(updated);
      return jsonResponse({ entries: updated }, 201);
    }

    // PATCH / DELETE /api/lexicon/:id
    const entryMatch = pathname.match(/^\/api\/lexicon\/(\d+)$/);
    if (entryMatch) {
      const id = Number(entryMatch[1]);
      const idx = entries.findIndex((e) => e.id === id);
      if (idx === -1) return jsonResponse({ error: '找不到該台灣手語詞彙。' }, 404);
      const target = entries[idx];

      if (method === 'DELETE') {
        if (contributor.role !== 'curator') {
          return jsonResponse({ error: '僅詞庫管理員可刪除詞條。' }, 403);
        }
        entries.splice(idx, 1);
        const updated = sortEntries(entries);
        writeJson(STORAGE_KEYS.entries, updated);
        return jsonResponse({ entries: updated, message: `已刪除「${target.term}」。` });
      }

      if (method === 'PATCH') {
        if (typeof body.term === 'string' && body.term.trim()) target.term = body.term.trim();
        if (typeof body.meaning === 'string' && body.meaning.trim()) target.meaning = body.meaning.trim();
        if (typeof body.handshapeNote === 'string') target.handshapeNote = body.handshapeNote.trim();
        if (typeof body.locationNote === 'string') target.locationNote = body.locationNote.trim();
        if (typeof body.movementNote === 'string') target.movementNote = body.movementNote.trim();
        if (typeof body.nmmNote === 'string') target.nmmNote = body.nmmNote.trim();
        if (body.specialAction !== undefined) {
          target.specialAction =
            body.specialAction === 'clear_screen_3x' || body.specialAction === 'backspace_last'
              ? (body.specialAction as SpecialAction)
              : null;
        }
        const motions = [...(target.canonicalMotions ?? [])];
        if (body.replaceMotion && typeof body.replaceMotionIndex === 'number') {
          const rIdx = body.replaceMotionIndex;
          if (rIdx < motions.length) motions[rIdx] = body.replaceMotion as MotionSample;
          else if (motions.length < 3) motions.push(body.replaceMotion as MotionSample);
        } else if (body.appendMotion && motions.length < 3) {
          motions.push(body.appendMotion as MotionSample);
        } else if (typeof body.removeMotionIndex === 'number') {
          motions.splice(body.removeMotionIndex, 1);
        }
        target.canonicalMotions = motions;
        target.canonicalMotion = motions[0] ?? null;
        target.version += 1;
        target.updatedAt = now;
        const updated = sortEntries(entries);
        writeJson(STORAGE_KEYS.entries, updated);
        return jsonResponse({ entry: target, entries: updated });
      }
    }

    // POST /api/votes
    if (pathname === '/api/votes' && method === 'POST') {
      const targetType = body.targetType === 'synonym' ? 'synonym' : 'entry';
      const targetId = Number(body.targetId);
      const voteType = String(body.voteType);
      const w = contributor.trustWeight || 1.0;

      if (targetType === 'entry') {
        const entry = entries.find((e) => e.id === targetId);
        if (!entry) return jsonResponse({ error: '找不到投票詞彙。' }, 404);
        const prev = entry.userVote;
        if (prev === 'confirm') entry.weightedConfirmVotes = Math.max(0, Number((entry.weightedConfirmVotes - w).toFixed(1)));
        if (prev === 'reject') entry.weightedRejectVotes = Math.max(0, Number((entry.weightedRejectVotes - w).toFixed(1)));
        if (prev === voteType) {
          entry.userVote = null;
        } else {
          if (voteType === 'confirm') entry.weightedConfirmVotes = Number((entry.weightedConfirmVotes + w).toFixed(1));
          if (voteType === 'reject') entry.weightedRejectVotes = Number((entry.weightedRejectVotes + w).toFixed(1));
          entry.userVote = voteType as 'confirm' | 'reject';
        }
        entry.netScore = Number((entry.weightedConfirmVotes - entry.weightedRejectVotes).toFixed(1));
      } else {
        for (const entry of entries) {
          const syn = entry.synonyms.find((s) => s.id === targetId);
          if (!syn) continue;
          const prev = syn.userVote;
          if (prev === 'synonym_up') syn.weightedUpvotes = Math.max(0, Number((syn.weightedUpvotes - w).toFixed(1)));
          if (prev === 'reject') syn.weightedDownvotes = Math.max(0, Number((syn.weightedDownvotes - w).toFixed(1)));
          if (prev === voteType) {
            syn.userVote = null;
          } else {
            if (voteType === 'synonym_up') syn.weightedUpvotes = Number((syn.weightedUpvotes + w).toFixed(1));
            if (voteType === 'reject') syn.weightedDownvotes = Number((syn.weightedDownvotes + w).toFixed(1));
            syn.userVote = voteType as 'synonym_up' | 'reject';
          }
          syn.netScore = Number((syn.weightedUpvotes - syn.weightedDownvotes).toFixed(1));
          break;
        }
      }

      const updated = sortEntries(entries);
      saveEntries(updated);
      return jsonResponse({ entries: updated, message: '已更新評分與最高票排序。' });
    }

    return jsonResponse({ error: '靜態展示模式不支援此端點。' }, 404);
  };
}

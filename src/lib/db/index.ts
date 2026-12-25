import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildFixedSymbolMotion,
  buildSyntheticMotion,
  FIXED_DIGIT_SEEDS,
  FIXED_ENGLISH_SEEDS,
  SEED_LEXICON_ENTRIES,
} from './seed';
import type {
  AuditLogItem,
  ContributorProfile,
  ExternalSource,
  LexiconEntry,
  LexiconStatus,
  LexiconSynonym,
  MotionSample,
  PersonalSlot,
  SignRegion,
  SignStyle,
  SpecialAction,
} from '@/types/sign';

let dbInstance: DatabaseSync | null = null;

function resolveDatabasePath(): string {
  const configured = process.env.DATABASE_PATH?.trim();
  if (configured === ':memory:') return ':memory:';
  const target = configured || path.join(process.cwd(), 'data', 'tsl.sqlite');
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return target;
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  const dbPath = resolveDatabasePath();
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  initSchema(db);
  seedIfEmpty(db);
  ensureFixedDigitsAndEnglishSeeded(db);

  dbInstance = db;
  return db;
}

export function resetDbForTests(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS contributors (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      trust_score REAL NOT NULL DEFAULT 10,
      trust_weight REAL NOT NULL DEFAULT 1.0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS external_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      license_note TEXT NOT NULL,
      compliance_status TEXT NOT NULL DEFAULT 'pending_review',
      imported_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lexicon_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term TEXT NOT NULL,
      meaning TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '日常對話',
      style TEXT NOT NULL DEFAULT 'tsl_natural',
      region TEXT NOT NULL DEFAULT 'general',
      handshape_note TEXT NOT NULL DEFAULT '',
      location_note TEXT NOT NULL DEFAULT '',
      movement_note TEXT NOT NULL DEFAULT '',
      nmm_note TEXT NOT NULL DEFAULT '',
      canonical_motion_json TEXT,
      status TEXT NOT NULL DEFAULT 'community_staging',
      creator_id TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      source_id INTEGER,
      special_action TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (creator_id) REFERENCES contributors(id),
      FOREIGN KEY (source_id) REFERENCES external_sources(id)
    );

    CREATE TABLE IF NOT EXISTS personal_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contributor_id TEXT NOT NULL,
      slot_index INTEGER NOT NULL CHECK(slot_index >= 1),
      term TEXT NOT NULL,
      terms_json TEXT NOT NULL DEFAULT '[]',
      meaning TEXT NOT NULL DEFAULT '',
      style TEXT NOT NULL DEFAULT 'tsl_natural',
      region TEXT NOT NULL DEFAULT 'general',
      nmm_hint TEXT NOT NULL DEFAULT '',
      samples_json TEXT NOT NULL DEFAULT '[]',
      linked_lexicon_id INTEGER,
      updated_at TEXT NOT NULL,
      UNIQUE(contributor_id, slot_index),
      FOREIGN KEY (contributor_id) REFERENCES contributors(id),
      FOREIGN KEY (linked_lexicon_id) REFERENCES lexicon_entries(id)
    );

    CREATE TABLE IF NOT EXISTS lexicon_synonyms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL,
      synonym_term TEXT NOT NULL,
      proposed_by TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      UNIQUE(entry_id, synonym_term),
      FOREIGN KEY (entry_id) REFERENCES lexicon_entries(id) ON DELETE CASCADE,
      FOREIGN KEY (proposed_by) REFERENCES contributors(id)
    );

    CREATE TABLE IF NOT EXISTS votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_type TEXT NOT NULL CHECK(target_type IN ('entry', 'synonym')),
      target_id INTEGER NOT NULL,
      contributor_id TEXT NOT NULL,
      vote_type TEXT NOT NULL CHECK(vote_type IN ('confirm', 'synonym_up', 'reject')),
      reason TEXT NOT NULL DEFAULT '',
      weight_snapshot REAL NOT NULL DEFAULT 1.0,
      created_at TEXT NOT NULL,
      UNIQUE(target_type, target_id, contributor_id),
      FOREIGN KEY (contributor_id) REFERENCES contributors(id)
    );

    CREATE TABLE IF NOT EXISTS lexicon_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      snapshot_json TEXT NOT NULL,
      editor_id TEXT NOT NULL,
      change_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (entry_id) REFERENCES lexicon_entries(id) ON DELETE CASCADE,
      FOREIGN KEY (editor_id) REFERENCES contributors(id)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id INTEGER,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (actor_id) REFERENCES contributors(id)
    );

    CREATE TABLE IF NOT EXISTS rate_limits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_key TEXT NOT NULL,
      action TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ingestion_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER NOT NULL,
      source_url TEXT NOT NULL,
      term TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'imported_staging',
      created_entry_id INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (source_id) REFERENCES external_sources(id)
    );

    CREATE INDEX IF NOT EXISTS idx_votes_target ON votes(target_type, target_id);
    CREATE INDEX IF NOT EXISTS idx_rate_limits_lookup ON rate_limits(actor_key, action, created_at_ms);
    CREATE INDEX IF NOT EXISTS idx_lexicon_status ON lexicon_entries(status);
  `);

  // Safe migration for existing SQLite files created before role/terms_json were added
  const contribCols = db.prepare('PRAGMA table_info(contributors)').all() as Array<{ name: string }>;
  if (!contribCols.some((c) => c.name === 'role')) {
    db.exec("ALTER TABLE contributors ADD COLUMN role TEXT NOT NULL DEFAULT 'member';");
  }
  const slotCols = db.prepare('PRAGMA table_info(personal_slots)').all() as Array<{ name: string }>;
  if (!slotCols.some((c) => c.name === 'terms_json')) {
    db.exec("ALTER TABLE personal_slots ADD COLUMN terms_json TEXT NOT NULL DEFAULT '[]';");
  }
  const lexCols = db.prepare('PRAGMA table_info(lexicon_entries)').all() as Array<{ name: string }>;
  if (!lexCols.some((c) => c.name === 'expires_at')) {
    db.exec('ALTER TABLE lexicon_entries ADD COLUMN expires_at TEXT;');
  }
  if (!lexCols.some((c) => c.name === 'special_action')) {
    db.exec('ALTER TABLE lexicon_entries ADD COLUMN special_action TEXT;');
    db.exec("UPDATE lexicon_entries SET special_action = 'clear_screen_3x' WHERE term = '清除';");
  }
}

function seedIfEmpty(db: DatabaseSync): void {
  const countRow = db.prepare('SELECT COUNT(*) as c FROM lexicon_entries').get() as { c: number };
  if (countRow.c > 0) return;

  const now = new Date().toISOString();

  // Create seed system & community reviewer contributors so realistic weighted vote counts exist
  const seedContributors = [
    { id: 'sys-tsl-curator', name: '台灣手語示範種子組', score: 90, weight: 3.0 },
    { id: 'seed-signer-1', name: '台北手語志工 A', score: 60, weight: 2.2 },
    { id: 'seed-signer-2', name: '台中手語講師 B', score: 85, weight: 3.0 },
    { id: 'seed-signer-3', name: '高雄社群夥伴 C', score: 50, weight: 2.2 },
    { id: 'seed-signer-4', name: '手語翻譯員 D', score: 85, weight: 3.0 },
  ];

  const insertContributor = db.prepare(`
    INSERT OR IGNORE INTO contributors (id, display_name, trust_score, trust_weight, status, created_at)
    VALUES (?, ?, ?, ?, 'active', ?)
  `);
  for (const c of seedContributors) {
    insertContributor.run(c.id, c.name, c.score, c.weight, now);
  }

  // Seed future external sources registry
  const insertSource = db.prepare(`
    INSERT INTO external_sources (name, base_url, license_note, compliance_status, imported_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const localProtoSource = insertSource.run(
    '本地影片骨架分析器（Prototype）',
    'local://video-landmark-analyzer',
    '由使用者本機影片經 MediaPipe 抽取匿名 24 幀骨架向量，不留存原始影音',
    'local_prototype',
    SEED_LEXICON_ENTRIES.length,
    now
  );
  insertSource.run(
    '台灣手語線上教學辭典（未來白名單接口）',
    'https://tsl.ccu.edu.tw/',
    '未來須遵守 robots.txt 與授權條款，僅萃取公開教學詞條之骨架特徵與標註出處',
    'pending_review',
    0,
    now
  );

  const insertEntry = db.prepare(`
    INSERT INTO lexicon_entries (
      term, meaning, category, style, region,
      handshape_note, location_note, movement_note, nmm_note,
      canonical_motion_json, status, creator_id, version, source_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);

  const insertSynonym = db.prepare(`
    INSERT INTO lexicon_synonyms (entry_id, synonym_term, proposed_by, status, created_at)
    VALUES (?, ?, ?, 'active', ?)
  `);

  const insertVote = db.prepare(`
    INSERT OR IGNORE INTO votes (target_type, target_id, contributor_id, vote_type, reason, weight_snapshot, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (actor_id, action, target_type, target_id, summary, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const sourceId = Number(localProtoSource.lastInsertRowid);

  for (let idx = 0; idx < SEED_LEXICON_ENTRIES.length; idx += 1) {
    const spec = SEED_LEXICON_ENTRIES[idx];
    const motion = buildSyntheticMotion(`seed-motion-${idx + 1}`, spec.pattern, spec.nmm);
    const res = insertEntry.run(
      spec.term,
      spec.meaning,
      spec.category,
      spec.style,
      spec.region,
      spec.handshapeNote,
      spec.locationNote,
      spec.movementNote,
      spec.nmmNote,
      JSON.stringify(motion),
      spec.status,
      'sys-tsl-curator',
      sourceId,
      now,
      now
    );
    const entryId = Number(res.lastInsertRowid);

    // Distribute realistic weighted confirm votes across seed contributors
    let remaining = spec.initialConfirmVotes;
    for (const voter of seedContributors) {
      if (remaining <= 0) break;
      const w = Math.min(remaining, Math.max(1.0, voter.weight));
      insertVote.run('entry', entryId, voter.id, 'confirm', '教學示範共識', Number(w.toFixed(1)), now);
      remaining = Number((remaining - w).toFixed(1));
    }

    for (const syn of spec.synonyms) {
      const synRes = insertSynonym.run(entryId, syn.term, 'sys-tsl-curator', now);
      const synId = Number(synRes.lastInsertRowid);
      let synRem = syn.upvotes;
      for (const voter of seedContributors) {
        if (synRem <= 0) break;
        const w = Math.min(synRem, Math.max(1.0, voter.weight));
        insertVote.run('synonym', synId, voter.id, 'synonym_up', '近義認同', Number(w.toFixed(1)), now);
        synRem = Number((synRem - w).toFixed(1));
      }
    }

    insertAudit.run(
      'sys-tsl-curator',
      'seed_init',
      'entry',
      entryId,
      `建立台灣手語示範詞條「${spec.term}」（狀態：${spec.status}）`,
      now
    );
  }
}

// Idempotently ensure fixed Digits (0-10) and English (A-Z) exist in lexicon_entries so curators can edit/re-record them
function ensureFixedDigitsAndEnglishSeeded(db: DatabaseSync): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO contributors (id, display_name, role, trust_score, trust_weight, status, created_at)
     VALUES ('sys-tsl-curator', '台灣手語示範種子組', 'curator', 90, 3.0, 'active', ?)`
  ).run(now);

  const checkExists = db.prepare(
    'SELECT id, canonical_motion_json FROM lexicon_entries WHERE term = ? AND category = ? LIMIT 1'
  );
  const insertFixed = db.prepare(`
    INSERT INTO lexicon_entries (
      term, meaning, category, style, region,
      handshape_note, location_note, movement_note, nmm_note,
      canonical_motion_json, status, creator_id, version, created_at, updated_at
    ) VALUES (?, ?, ?, 'tsl_natural', 'general', ?, ?, ?, ?, ?, 'verified', 'sys-tsl-curator', 1, ?, ?)
  `);
  const insertVote = db.prepare(`
    INSERT OR IGNORE INTO votes (target_type, target_id, contributor_id, vote_type, reason, weight_snapshot, created_at)
    VALUES ('entry', ?, 'sys-tsl-curator', 'confirm', '固定基礎字符詞條', 2.0, ?)
  `);

  for (const item of [...FIXED_DIGIT_SEEDS, ...FIXED_ENGLISH_SEEDS]) {
    const defaultMotion = buildFixedSymbolMotion(
      `seed-fixed-${item.category === '數字（固定）' ? 'num' : 'en'}-${item.term}`,
      item.pose
    );
    const motionJson = JSON.stringify([defaultMotion]);
    const existing = checkExists.get(item.term, item.category) as
      | { id: number; canonical_motion_json: string | null }
      | undefined;

    if (existing) {
      // Never overwrite or re-fill existing entries (preserves curator deletions & custom recordings)
      continue;
    }

    // New digits get default skeleton on initial seed; new English entries start ready for real hand capture
    const initialJson = item.category === '數字（固定）' ? motionJson : null;
    const res = insertFixed.run(
      item.term,
      item.meaning,
      item.category,
      item.handshapeNote,
      item.locationNote,
      item.movementNote,
      item.nmmNote,
      initialJson,
      now,
      now
    );
    insertVote.run(Number(res.lastInsertRowid), now);
  }
}

export function getContributorById(id: string): ContributorProfile | null {
  const db = getDb();
  const row = db
    .prepare(
      'SELECT id, display_name, role, trust_score, trust_weight, status, created_at FROM contributors WHERE id = ?'
    )
    .get(id) as
    | {
        id: string;
        display_name: string;
        role: 'member' | 'curator';
        trust_score: number;
        trust_weight: number;
        status: 'active' | 'watch' | 'restricted';
        created_at: string;
      }
    | undefined;

  if (!row) return null;
  return {
    id: row.id,
    displayName: row.display_name,
    role: row.role === 'curator' ? 'curator' : 'member',
    trustScore: row.trust_score,
    trustWeight: row.trust_weight,
    status: row.status,
    createdAt: row.created_at,
  };
}

export function listPersonalSlots(contributorId: string): PersonalSlot[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, contributor_id, slot_index, term, terms_json, meaning, style, region, nmm_hint, samples_json, linked_lexicon_id, updated_at
       FROM personal_slots
       WHERE contributor_id = ?
       ORDER BY slot_index ASC`
    )
    .all(contributorId) as Array<{
    id: number;
    contributor_id: string;
    slot_index: number;
    term: string;
    terms_json: string;
    meaning: string;
    style: SignStyle;
    region: SignRegion;
    nmm_hint: string;
    samples_json: string;
    linked_lexicon_id: number | null;
    updated_at: string;
  }>;

  return rows.map((r) => {
    const parsedTerms = safeJsonParse<string[]>(r.terms_json, []);
    const terms = parsedTerms.length > 0 ? parsedTerms.slice(0, 5) : [r.term];
    return {
      id: r.id,
      contributorId: r.contributor_id,
      slotIndex: r.slot_index,
      term: terms[0] ?? r.term,
      terms,
      meaning: r.meaning,
      style: r.style,
      region: r.region,
      nmmHint: r.nmm_hint,
      samples: safeJsonParse<MotionSample[]>(r.samples_json, []),
      linkedLexiconId: r.linked_lexicon_id,
      updatedAt: r.updated_at,
    };
  });
}

export function listLexiconEntries(options: {
  contributorId?: string;
  query?: string;
  status?: LexiconStatus | 'all';
  style?: SignStyle | 'all';
  category?: string;
  sort?: 'top_votes' | 'newest' | 'disputed';
}): LexiconEntry[] {
  const db = getDb();
  const nowIso = new Date().toISOString();

  // Auto-expire unreviewed user submissions older than 7 days
  db.prepare(
    "UPDATE lexicon_entries SET status = 'archived', updated_at = ? WHERE status = 'community_staging' AND expires_at IS NOT NULL AND expires_at < ?"
  ).run(nowIso, nowIso);

  const where: string[] = ["e.status != 'archived'"];
  const params: Array<string | number> = [];

  if (options.status && options.status !== 'all') {
    where.push('e.status = ?');
    params.push(options.status);
  }
  if (options.style && options.style !== 'all') {
    where.push('e.style = ?');
    params.push(options.style);
  }
  if (options.category && options.category !== 'all') {
    where.push('e.category = ?');
    params.push(options.category);
  }
  if (options.query?.trim()) {
    const like = `%${options.query.trim()}%`;
    where.push(
      `(e.term LIKE ? OR e.meaning LIKE ? OR EXISTS (SELECT 1 FROM lexicon_synonyms s WHERE s.entry_id = e.id AND s.synonym_term LIKE ?))`
    );
    params.push(like, like, like);
  }

  const rows = db
    .prepare(
      `SELECT
        e.*,
        COALESCE(SUM(CASE WHEN v.vote_type = 'confirm' THEN v.weight_snapshot ELSE 0 END), 0) AS weighted_confirm,
        COALESCE(SUM(CASE WHEN v.vote_type = 'reject' THEN v.weight_snapshot ELSE 0 END), 0) AS weighted_reject,
        COUNT(DISTINCT CASE WHEN v.vote_type = 'confirm' THEN v.contributor_id END) AS unique_confirm,
        COUNT(DISTINCT CASE WHEN v.vote_type = 'reject' THEN v.contributor_id END) AS unique_reject,
        COUNT(v.id) AS total_votes
       FROM lexicon_entries e
       LEFT JOIN votes v ON v.target_type = 'entry' AND v.target_id = e.id
       WHERE ${where.join(' AND ')}
       GROUP BY e.id`
    )
    .all(...params) as Array<{
    id: number;
    term: string;
    meaning: string;
    category: string;
    style: SignStyle;
    region: SignRegion;
    handshape_note: string;
    location_note: string;
    movement_note: string;
    nmm_note: string;
    canonical_motion_json: string | null;
    status: LexiconStatus;
    creator_id: string;
    version: number;
    source_id: number | null;
    special_action: string | null;
    expires_at: string | null;
    created_at: string;
    updated_at: string;
    weighted_confirm: number;
    weighted_reject: number;
    unique_confirm: number;
    unique_reject: number;
    total_votes: number;
  }>;

  const synRows = db
    .prepare(
      `SELECT
        s.*,
        COALESCE(SUM(CASE WHEN v.vote_type = 'synonym_up' THEN v.weight_snapshot ELSE 0 END), 0) AS weighted_up,
        COALESCE(SUM(CASE WHEN v.vote_type = 'reject' THEN v.weight_snapshot ELSE 0 END), 0) AS weighted_down
       FROM lexicon_synonyms s
       LEFT JOIN votes v ON v.target_type = 'synonym' AND v.target_id = s.id
       WHERE s.status = 'active'
       GROUP BY s.id`
    )
    .all() as Array<{
    id: number;
    entry_id: number;
    synonym_term: string;
    proposed_by: string;
    status: 'active' | 'hidden';
    created_at: string;
    weighted_up: number;
    weighted_down: number;
  }>;

  const userVotesMap = new Map<string, 'confirm' | 'synonym_up' | 'reject'>();
  if (options.contributorId) {
    const userVotes = db
      .prepare('SELECT target_type, target_id, vote_type FROM votes WHERE contributor_id = ?')
      .all(options.contributorId) as Array<{
      target_type: string;
      target_id: number;
      vote_type: 'confirm' | 'synonym_up' | 'reject';
    }>;
    for (const uv of userVotes) {
      userVotesMap.set(`${uv.target_type}:${uv.target_id}`, uv.vote_type);
    }
  }

  const synonymsByEntry = new Map<number, LexiconSynonym[]>();
  for (const s of synRows) {
    const netScore = Number((s.weighted_up - s.weighted_down).toFixed(1));
    const userVoteRaw = userVotesMap.get(`synonym:${s.id}`) ?? null;
    const syn: LexiconSynonym = {
      id: s.id,
      entryId: s.entry_id,
      synonymTerm: s.synonym_term,
      proposedBy: s.proposed_by,
      weightedUpvotes: Number(s.weighted_up.toFixed(1)),
      weightedDownvotes: Number(s.weighted_down.toFixed(1)),
      netScore,
      status: s.status,
      userVote: userVoteRaw === 'synonym_up' || userVoteRaw === 'reject' ? userVoteRaw : null,
      createdAt: s.created_at,
    };
    const arr = synonymsByEntry.get(s.entry_id) ?? [];
    arr.push(syn);
    synonymsByEntry.set(s.entry_id, arr);
  }

  // Sort every entry's synonyms strictly by netScore DESC (即時最高票排在最前面)
  for (const [, list] of synonymsByEntry) {
    list.sort((a, b) => b.netScore - a.netScore || b.weightedUpvotes - a.weightedUpvotes || a.id - b.id);
  }

  const entries: LexiconEntry[] = rows.map((r) => {
    const synonyms = synonymsByEntry.get(r.id) ?? [];
    const weightedConfirm = Number(r.weighted_confirm.toFixed(1));
    const weightedReject = Number(r.weighted_reject.toFixed(1));
    const netScore = Number((weightedConfirm - weightedReject).toFixed(1));
    const userVoteRaw = userVotesMap.get(`entry:${r.id}`) ?? null;

    // If a synonym has strictly higher weighted net score than the primary term, surface it as topDisplayTerm
    const topSyn = synonyms[0];
    const topDisplayTerm = topSyn && topSyn.netScore > netScore ? topSyn.synonymTerm : r.term;

    const canonicalMotions = parseCanonicalMotions(r.canonical_motion_json);
    const expiresAt = r.expires_at ?? null;
    const daysRemaining =
      expiresAt && r.status === 'community_staging'
        ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86_400_000))
        : null;

    return {
      id: r.id,
      term: r.term,
      meaning: r.meaning,
      category: r.category,
      style: r.style,
      region: r.region,
      handshapeNote: r.handshape_note,
      locationNote: r.location_note,
      movementNote: r.movement_note,
      nmmNote: r.nmm_note,
      canonicalMotion: canonicalMotions[0] ?? null,
      canonicalMotions,
      status: r.status,
      creatorId: r.creator_id,
      version: r.version,
      sourceId: r.source_id,
      weightedConfirmVotes: weightedConfirm,
      weightedRejectVotes: weightedReject,
      netScore,
      uniqueConfirmVoters: r.unique_confirm,
      uniqueRejectVoters: r.unique_reject,
      totalVotes: r.total_votes,
      synonyms,
      topDisplayTerm,
      userVote: userVoteRaw === 'confirm' || userVoteRaw === 'reject' ? userVoteRaw : null,
      specialAction:
        r.special_action === 'clear_screen_3x' || r.special_action === 'backspace_last'
          ? (r.special_action as SpecialAction)
          : null,
      expiresAt,
      daysRemaining,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });

  const sortMode = options.sort ?? 'top_votes';
  if (sortMode === 'newest') {
    entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  } else if (sortMode === 'disputed') {
    entries.sort(
      (a, b) =>
        (b.status === 'disputed' ? 1 : 0) - (a.status === 'disputed' ? 1 : 0) ||
        b.weightedRejectVotes - a.weightedRejectVotes ||
        b.netScore - a.netScore
    );
  } else {
    // Default: 即時最高票優先 (netScore DESC -> weightedConfirmVotes DESC -> totalVotes DESC)
    entries.sort(
      (a, b) =>
        b.netScore - a.netScore ||
        b.weightedConfirmVotes - a.weightedConfirmVotes ||
        b.totalVotes - a.totalVotes ||
        b.updatedAt.localeCompare(a.updatedAt)
    );
  }

  return entries;
}

export function listAuditLogs(limit = 30): AuditLogItem[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.id, a.actor_id, COALESCE(c.display_name, a.actor_id) as actor_name,
              a.action, a.target_type, a.target_id, a.summary, a.created_at
       FROM audit_logs a
       LEFT JOIN contributors c ON c.id = a.actor_id
       ORDER BY a.id DESC
       LIMIT ?`
    )
    .all(limit) as Array<{
    id: number;
    actor_id: string;
    actor_name: string;
    action: string;
    target_type: string;
    target_id: number | null;
    summary: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    actorId: r.actor_id,
    actorName: r.actor_name,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    summary: r.summary,
    createdAt: r.created_at,
  }));
}

export function listExternalSources(): ExternalSource[] {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, name, base_url, license_note, compliance_status, imported_count, created_at FROM external_sources ORDER BY id ASC'
    )
    .all() as Array<{
    id: number;
    name: string;
    base_url: string;
    license_note: string;
    compliance_status: ExternalSource['complianceStatus'];
    imported_count: number;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    baseUrl: r.base_url,
    licenseNote: r.license_note,
    complianceStatus: r.compliance_status,
    importedCount: r.imported_count,
    createdAt: r.created_at,
  }));
}

export function checkAndRecordRateLimit(
  actorKey: string,
  action:
    | 'vote'
    | 'create_entry'
    | 'create_synonym'
    | 'edit_entry'
    | 'compose'
    | 'curator_auth'
    | 'upsert_slot',
  maxCount: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const db = getDb();
  const nowMs = Date.now();
  const cutoff = nowMs - windowMs;

  db.prepare('DELETE FROM rate_limits WHERE created_at_ms < ?').run(nowMs - 3600_000);

  const row = db
    .prepare(
      `SELECT COUNT(*) as c, MIN(created_at_ms) as oldest
       FROM rate_limits
       WHERE actor_key = ? AND action = ? AND created_at_ms >= ?`
    )
    .get(actorKey, action, cutoff) as { c: number; oldest: number | null };

  if (row.c >= maxCount) {
    const oldest = row.oldest ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    return { allowed: false, retryAfterSec };
  }

  db.prepare('INSERT INTO rate_limits (actor_key, action, created_at_ms) VALUES (?, ?, ?)').run(
    actorKey,
    action,
    nowMs
  );
  return { allowed: true, retryAfterSec: 0 };
}

export function recordAuditLog(
  actorId: string,
  action: string,
  targetType: string,
  targetId: number | null,
  summary: string
): void {
  const db = getDb();
  db.prepare(
    'INSERT INTO audit_logs (actor_id, action, target_type, target_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(actorId, action, targetType, targetId, summary, new Date().toISOString());
}

export function parseCanonicalMotions(raw: string | null): MotionSample[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as MotionSample | MotionSample[] | null;
    if (!parsed) return [];
    if (Array.isArray(parsed)) {
      return parsed.filter((m) => m && Array.isArray(m.frames)).slice(0, 3);
    }
    if (Array.isArray(parsed.frames)) {
      return [parsed];
    }
    return [];
  } catch {
    return [];
  }
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPath = path.join(process.cwd(), 'data', 'tsl.sqlite');
const outPath = path.join(process.cwd(), 'public', 'data', 'lexicon-snapshot.json');

if (!fs.existsSync(dbPath)) {
  console.error('SQLite database not found at:', dbPath);
  process.exit(1);
}

const db = new DatabaseSync(dbPath);

const round4 = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10000) / 10000 : 0);
const round3 = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0);

function compactMotion(m) {
  if (!m || !Array.isArray(m.frames)) return null;
  return {
    id: m.id,
    recordedAt: m.recordedAt,
    frameCount: m.frameCount,
    durationMs: m.durationMs,
    nmmSummary: m.nmmSummary,
    frames: m.frames.map((f, idx) => {
      // Keep full 24-frame recognition vectors (3-decimal precision) while halving redundant preview keyframes for fast mobile load & Safari localStorage safety
      const keepPreview = idx % 2 === 0;
      return {
        t: round3(f.t),
        vec: Array.isArray(f.vec) ? f.vec.map(round3) : [],
        hasLeftHand: Boolean(f.hasLeftHand),
        hasRightHand: Boolean(f.hasRightHand),
        previewLeft:
          keepPreview && Array.isArray(f.previewLeft)
            ? f.previewLeft.map((p) => ({ x: round3(p.x), y: round3(p.y) }))
            : null,
        previewRight:
          keepPreview && Array.isArray(f.previewRight)
            ? f.previewRight.map((p) => ({ x: round3(p.x), y: round3(p.y) }))
            : null,
        nmm: f.nmm
          ? {
              browRaise: round3(f.nmm.browRaise),
              browFurrow: round3(f.nmm.browFurrow),
              smile: round3(f.nmm.smile),
              mouthOpen: round3(f.nmm.mouthOpen),
              headYaw: round3(f.nmm.headYaw),
              headPitch: round3(f.nmm.headPitch),
            }
          : { browRaise: 0, browFurrow: 0, smile: 0, mouthOpen: 0, headYaw: 0, headPitch: 0 },
      };
    }),
  };
}

function parseMotions(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map(compactMotion).filter(Boolean).slice(0, 3);
  } catch {
    return [];
  }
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
     WHERE e.status != 'archived'
     GROUP BY e.id`
  )
  .all();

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
  .all();

const synonymsByEntry = new Map();
for (const s of synRows) {
  const netScore = Number((s.weighted_up - s.weighted_down).toFixed(1));
  const arr = synonymsByEntry.get(s.entry_id) ?? [];
  arr.push({
    id: s.id,
    entryId: s.entry_id,
    synonymTerm: s.synonym_term,
    proposedBy: 'community',
    weightedUpvotes: Number(s.weighted_up.toFixed(1)),
    weightedDownvotes: Number(s.weighted_down.toFixed(1)),
    netScore,
    status: s.status,
    userVote: null,
    createdAt: s.created_at,
  });
  synonymsByEntry.set(s.entry_id, arr);
}

for (const list of synonymsByEntry.values()) {
  list.sort((a, b) => b.netScore - a.netScore || b.weightedUpvotes - a.weightedUpvotes || a.id - b.id);
}

const entries = rows.map((r) => {
  const synonyms = synonymsByEntry.get(r.id) ?? [];
  const weightedConfirm = Number(r.weighted_confirm.toFixed(1));
  const weightedReject = Number(r.weighted_reject.toFixed(1));
  const netScore = Number((weightedConfirm - weightedReject).toFixed(1));
  const topSyn = synonyms[0];
  const topDisplayTerm = topSyn && topSyn.netScore > netScore ? topSyn.synonymTerm : r.term;
  const canonicalMotions = parseMotions(r.canonical_motion_json);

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
    creatorId: 'community',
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
    userVote: null,
    specialAction:
      r.special_action === 'clear_screen_3x' || r.special_action === 'backspace_last'
        ? r.special_action
        : null,
    expiresAt: r.expires_at ?? null,
    daysRemaining: null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
});

entries.sort((a, b) => b.netScore - a.netScore || b.weightedConfirmVotes - a.weightedConfirmVotes || a.id - b.id);

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(entries), 'utf8');
const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
console.log(`Exported ${entries.length} compact lexicon entries to ${outPath} (${kb} KB)`);

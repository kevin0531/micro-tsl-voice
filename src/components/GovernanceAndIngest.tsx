'use client';

import { useRef, useState } from 'react';
import {
  Database,
  FileCode2,
  Film,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { buildMotionSample, normalizeRawFrame } from '@/lib/sign/features';
import { TslMediaPipeTracker } from '@/lib/sign/mediapipe-tracker';
import { SkeletonPreview } from './SkeletonPreview';
import type {
  AuditLogItem,
  ContributorProfile,
  ExternalSource,
  LexiconEntry,
  MotionSample,
  NormalizedSignFrame,
} from '@/types/sign';

interface GovernanceAndIngestProps {
  contributor: ContributorProfile | null;
  entries: LexiconEntry[];
  logs: AuditLogItem[];
  sources: ExternalSource[];
  onEntriesUpdated: (entries: LexiconEntry[]) => void;
  onRefreshAudit: () => Promise<void>;
  onAnnounce: (msg: string) => void;
  onAlert: (msg: string) => void;
}

export function GovernanceAndIngest({
  contributor,
  entries,
  logs,
  sources,
  onEntriesUpdated,
  onRefreshAudit,
  onAnnounce,
  onAlert,
}: GovernanceAndIngestProps) {
  const [reviewingId, setReviewingId] = useState<number | null>(null);

  const pendingReviewEntries = entries.filter(
    (e) => e.status === 'community_staging' || e.status === 'disputed'
  );
  const verifiedCount = entries.filter((e) => e.status === 'verified').length;
  const digitsRecordedCount = entries.filter(
    (e) => e.category === '數字（固定）' && (e.canonicalMotions?.length ?? 0) > 0
  ).length;
  const englishRecordedCount = entries.filter(
    (e) => e.category === '英文（固定）' && (e.canonicalMotions?.length ?? 0) > 0
  ).length;

  const handleCuratorReview = async (
    entry: LexiconEntry,
    action: 'approve' | 'reject' | 'extend_7d'
  ) => {
    setReviewingId(entry.id);
    try {
      const res = await fetch(`/api/lexicon/${entry.id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as {
        entries?: LexiconEntry[];
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        onAlert(data.error ?? '審查失敗。');
        return;
      }
      if (data.entries) onEntriesUpdated(data.entries);
      await onRefreshAudit();
      onAnnounce(data.message ?? '審查完成。');
    } finally {
      setReviewingId(null);
    }
  };
  const [term, setTerm] = useState('');
  const [meaning, setMeaning] = useState('');
  const [sourceUrl, setSourceUrl] = useState('https://tsl.ccu.edu.tw/example-entry');
  const [handshapeNote, setHandshapeNote] = useState('');
  const [locationNote, setLocationNote] = useState('');
  const [movementNote, setMovementNote] = useState('');
  const [nmmNote, setNmmNote] = useState('');
  const [extractedMotion, setExtractedMotion] = useState<MotionSample | null>(null);
  const [analyzingVideo, setAnalyzingVideo] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null);

  // Extract normalized 24-frame skeleton parameters in browser memory from a local video file;
  // video object URL is revoked immediately after parsing — ZERO video file uploaded or stored!
  const handleLocalVideoAnalyze = async (file: File | undefined) => {
    if (!file) return;
    setAnalyzingVideo(true);
    const objectUrl = URL.createObjectURL(file);

    try {
      const video = hiddenVideoRef.current;
      if (!video) throw new Error('播放器未就緒');

      video.src = objectUrl;
      video.muted = true;
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('無法讀取影片格式，請使用 MP4 或 WebM。'));
      });

      const tracker = new TslMediaPipeTracker();
      await tracker.init();

      const duration = Math.min(4.0, Math.max(0.8, video.duration || 2.0));
      const sampleCount = 20;
      const frames: NormalizedSignFrame[] = [];

      for (let i = 0; i < sampleCount; i += 1) {
        const targetTime = (i / Math.max(1, sampleCount - 1)) * duration;
        video.currentTime = targetTime;
        await new Promise<void>((resolve) => {
          video.onseeked = () => resolve();
        });
        const out = tracker.detectForVideo(video, Math.round(targetTime * 1000) + i * 50 + 1);
        if (out) {
          frames.push(normalizeRawFrame(out.raw, i / (sampleCount - 1)));
        }
      }

      tracker.close();

      if (frames.length < 8) {
        throw new Error('影片中未偵測到足夠的手部骨架影格（需至少 8 幀）。');
      }

      const sample = buildMotionSample(frames, duration * 1000, `ingest-${Date.now()}`);
      setExtractedMotion(sample);
      if (!term) {
        setTerm(file.name.replace(/\.[^.]+$/, '').slice(0, 24));
      }
      onAnnounce('已完成本機影片骨架抽取並立即釋放影片，只保留純字符骨架參數！');
    } catch (err) {
      onAlert(err instanceof Error ? err.message : '分析影片失敗。');
    } finally {
      URL.revokeObjectURL(objectUrl);
      if (hiddenVideoRef.current) {
        hiddenVideoRef.current.removeAttribute('src');
        hiddenVideoRef.current.load();
      }
      setAnalyzingVideo(false);
    }
  };

  // Generate sample pure-character skeleton JSON to test the ingestion API without any video file
  const generateDemoJsonMotion = () => {
    const frames: NormalizedSignFrame[] = Array.from({ length: 24 }, (_, i) => {
      const t = i / 23;
      const rx = 0.54 + Math.sin(t * Math.PI * 2) * 0.08;
      const ry = 0.52 - t * 0.14;
      return normalizeRawFrame(
        {
          leftHand: null,
          rightHand: Array.from({ length: 21 }, (_, k) => ({
            x: rx + (k % 5) * 0.018,
            y: ry - Math.floor(k / 5) * 0.024,
            z: 0,
          })),
          leftShoulder: { x: 0.34, y: 0.62, z: 0 },
          rightShoulder: { x: 0.66, y: 0.62, z: 0 },
          nmm: {
            browRaise: 0.58,
            browFurrow: 0.06,
            smile: 0.4,
            mouthOpen: 0.2,
            headYaw: 0.05,
            headPitch: 0.15,
          },
        },
        t
      );
    });

    setExtractedMotion(buildMotionSample(frames, 1500, `param-json-${Date.now()}`));
    if (!term) setTerm('捷運站');
    if (!meaning) setMeaning('詢問附近捷運站方向（純字符骨架參數匯入示範）');
    if (!handshapeNote) setHandshapeNote('雙手食指比出軌道延伸手形');
    if (!nmmNote) setNmmNote('問路時挑眉並注視對方');
    onAnnounce('已產生 24 幀純字符骨架參數 JSON，可直接測試匯入沙盒。');
  };

  const submitIngestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extractedMotion) {
      onAlert('請先從影片抽取骨架參數或產生示範純字符參數。');
      return;
    }
    setSubmitting(true);
    try {
      const sourceId = sources[0]?.id ?? 1;
      const res = await fetch('/api/ingestion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceId,
          sourceUrl,
          term,
          meaning,
          category: '外部匯入詞彙',
          style: 'tsl_natural',
          region: 'general',
          handshapeNote,
          locationNote,
          movementNote,
          nmmNote,
          canonicalMotion: extractedMotion,
        }),
      });
      const data = (await res.json()) as {
        entries?: LexiconEntry[];
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        onAlert(data.error ?? '匯入失敗。');
        return;
      }
      if (data.entries) onEntriesUpdated(data.entries);
      await onRefreshAudit();
      setTerm('');
      setMeaning('');
      setExtractedMotion(null);
      onAnnounce(data.message ?? '已匯入純字符骨架參數至社群沙盒。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Top Admin Review & Maintenance Dashboard */}
      <section
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5"
        aria-label="管理員審查與詞庫維修中心"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[var(--ink-primary)]">
              管理員審查與詞庫維修中心
            </h2>
            <p className="text-xs text-[var(--ink-secondary)]">
              一般用戶新增詞彙先保留 7 天待審；由管理員負責審查收錄、退回刪除與骨架資料維護。
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="tabular-nums rounded-lg bg-[var(--accent-sign-soft)] px-2.5 py-1 font-bold text-[var(--accent-sign)]">
              正式詞庫 {verifiedCount}
            </span>
            <span className="tabular-nums rounded-lg bg-[var(--accent-nmm-soft)] px-2.5 py-1 font-bold text-[var(--accent-nmm)]">
              待審查 {pendingReviewEntries.length}
            </span>
            <span className="tabular-nums rounded-lg bg-[var(--bg-muted)] px-2.5 py-1 font-semibold text-[var(--ink-primary)]">
              數字骨架 {digitsRecordedCount}/11
            </span>
            <span className="tabular-nums rounded-lg bg-[var(--bg-muted)] px-2.5 py-1 font-semibold text-[var(--ink-primary)]">
              英文骨架 {englishRecordedCount}/26
            </span>
          </div>
        </div>

        {/* Pending 7-day Review Queue */}
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-bold text-[var(--ink-primary)]">
            待審查新詞彙佇列（保留 7 天，逾期自動下架）
          </h3>
          {pendingReviewEntries.length === 0 ? (
            <p className="rounded-xl bg-[var(--bg-paper)] px-4 py-3 text-xs text-[var(--ink-secondary)]">
              目前沒有待審查的新詞彙申請。
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {pendingReviewEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--accent-nmm)]/40 bg-[var(--bg-paper)] p-3.5 sm:flex-row sm:items-center"
                >
                  <div className="flex items-center gap-3">
                    <SkeletonPreview
                      motion={entry.canonicalMotion}
                      width={96}
                      height={70}
                      label={`${entry.term} 待審骨架`}
                    />
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-base font-bold text-[var(--ink-primary)]">
                          {entry.term}
                        </span>
                        <span className="rounded-full bg-[var(--accent-nmm-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--accent-nmm)]">
                          {entry.daysRemaining !== null ? `剩 ${entry.daysRemaining} 天` : '待審查'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">{entry.meaning}</p>
                      <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                        骨架 {entry.canonicalMotions?.length ?? 0} 組・評分 {entry.netScore}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 sm:flex-col">
                    <button
                      type="button"
                      disabled={reviewingId === entry.id}
                      onClick={() => void handleCuratorReview(entry, 'approve')}
                      className="min-h-[34px] rounded-lg bg-[var(--accent-sign)] px-3 text-xs font-bold text-white hover:bg-[var(--accent-sign-hover)] disabled:opacity-50"
                    >
                      ✓ 通過進詞庫
                    </button>
                    <button
                      type="button"
                      disabled={reviewingId === entry.id}
                      onClick={() => void handleCuratorReview(entry, 'extend_7d')}
                      className="min-h-[34px] rounded-lg border border-[var(--border-strong)] bg-white px-3 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]"
                    >
                      延長 7 天
                    </button>
                    <button
                      type="button"
                      disabled={reviewingId === entry.id}
                      onClick={() => void handleCuratorReview(entry, 'reject')}
                      className="min-h-[34px] rounded-lg bg-[var(--accent-reject)] px-3 text-xs font-bold text-white disabled:opacity-50"
                    >
                      ✕ 退回下架
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left 6 cols: Future External TSL Website / Pure-Character Parameter Ingestion */}
      <section className="flex flex-col gap-5 lg:col-span-6" aria-label="未來外部台灣手語網站骨架參數匯入">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold text-[var(--ink-primary)]">
                外部手語動作分析與純字符參數匯入
              </h2>
              <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                嚴格遵守<strong>「零影音檔保存」</strong>原則：未來從授權台灣手語網站抓取影片時，僅於端側或離線管線解析出 24 幀骨架向量與手形／位置／動作／表情字符資料存入沙盒，原影音不落盤。
              </p>
            </div>
            <span className="shrink-0 rounded-full bg-[var(--accent-sign-soft)] px-2.5 py-1 text-[11px] font-bold text-[var(--accent-sign)]">
              只存字符參數
            </span>
          </div>

          <video ref={hiddenVideoRef} className="hidden" playsInline muted />

          <div className="mt-4 flex flex-wrap gap-2">
            <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl bg-[var(--ink-primary)] px-4 text-xs font-semibold text-white hover:opacity-90">
              {analyzingVideo ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Film className="h-4 w-4" aria-hidden="true" />
              )}
              {analyzingVideo ? '本機抽骨架中（不上傳影片）…' : '選取影片抽骨架參數（不存影片）'}
              <input
                type="file"
                accept="video/mp4,video/webm,video/quicktime"
                className="visually-hidden"
                disabled={analyzingVideo}
                onChange={(e) => void handleLocalVideoAnalyze(e.target.files?.[0])}
              />
            </label>

            <button
              type="button"
              onClick={generateDemoJsonMotion}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[var(--border-strong)] px-3.5 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]"
            >
              <FileCode2 className="h-4 w-4" aria-hidden="true" />
              產生示範純字符骨架 JSON
            </button>
          </div>

          {extractedMotion && (
            <div className="mt-4 flex flex-col gap-3 rounded-xl bg-[var(--bg-paper)] p-3 sm:flex-row sm:items-center">
              <SkeletonPreview
                motion={extractedMotion}
                width={152}
                height={104}
                label="剛抽取之純字符骨架參數重播"
              />
              <div className="text-xs text-[var(--ink-secondary)]">
                <p className="font-bold text-[var(--accent-sign)]">
                  骨架參數就緒（{extractedMotion.frameCount} 幀 • 約{' '}
                  {(JSON.stringify(extractedMotion).length / 1024).toFixed(1)} KB 純文字）
                </p>
                <p className="mt-1">
                  臉部語氣偵測：挑眉 {Math.round(extractedMotion.nmmSummary.browRaise * 100)}% ／
                  微笑 {Math.round(extractedMotion.nmmSummary.smile * 100)}%
                </p>
                <p className="mt-0.5 text-[11px]">影片檔已釋放，送出時僅傳送純 JSON 字符資料。</p>
              </div>
            </div>
          )}

          <form onSubmit={submitIngestion} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="ing-term" className="block text-xs font-semibold">
                詞彙名稱 *
              </label>
              <input
                id="ing-term"
                required
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                placeholder="例如：捷運站、Taipei"
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="ing-url" className="block text-xs font-semibold">
                來源網址出處標註
              </label>
              <input
                id="ing-url"
                required
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="ing-meaning" className="block text-xs font-semibold">
                詞彙釋義 *
              </label>
              <input
                id="ing-meaning"
                required
                value={meaning}
                onChange={(e) => setMeaning(e.target.value)}
                placeholder="輸入該詞彙的語意說明"
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <input
              aria-label="手形參數描述"
              value={handshapeNote}
              onChange={(e) => setHandshapeNote(e.target.value)}
              placeholder="手形描述"
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
            />
            <input
              aria-label="位置參數描述"
              value={locationNote}
              onChange={(e) => setLocationNote(e.target.value)}
              placeholder="位置描述"
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
            />
            <input
              aria-label="動作軌跡描述"
              value={movementNote}
              onChange={(e) => setMovementNote(e.target.value)}
              placeholder="動作軌跡描述"
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
            />
            <input
              aria-label="非手控臉部表情描述"
              value={nmmNote}
              onChange={(e) => setNmmNote(e.target.value)}
              placeholder="臉部表情與肩膀姿態（NMM）"
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
            />
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={submitting || !extractedMotion}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[var(--accent-sign)] px-4 text-sm font-bold text-white hover:bg-[var(--accent-sign-hover)] disabled:opacity-45"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                {submitting ? '匯入中…' : '將純字符骨架匯入社群沙盒'}
              </button>
            </div>
          </form>
        </div>

        {/* Registered Future External Sources */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <h3 className="flex items-center gap-2 text-base font-bold text-[var(--ink-primary)]">
            <Database className="h-4 w-4 text-[var(--accent-sign)]" aria-hidden="true" />
            外部台灣手語來源白名單（未來擴充接口）
          </h3>
          <ul className="mt-3 flex flex-col gap-2.5">
            {sources.map((src) => (
              <li
                key={src.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--ink-primary)]">{src.name}</span>
                  <span className="tabular-nums rounded-full bg-white px-2 py-0.5 font-semibold text-[var(--accent-sign)]">
                    已匯入 {src.importedCount} 詞
                  </span>
                </div>
                <p className="mt-1 text-[var(--ink-secondary)]">{src.licenseNote}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Right 6 cols: Anti-Vandalism Security & Live Audit Log */}
      <section className="flex flex-col gap-5 lg:col-span-6" aria-label="防惡意破壞機制與審計日誌">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-lg font-bold text-[var(--ink-primary)]">
              <ShieldCheck className="h-5 w-5 text-[var(--accent-sign)]" aria-hidden="true" />
              六層防破壞守護機制
            </h2>
            {contributor && (
              <span className="tabular-nums rounded-full bg-[var(--accent-sign-soft)] px-3 py-1 text-xs font-bold text-[var(--accent-sign)]">
                {contributor.displayName}（{contributor.role === 'curator' ? '詞庫管理員' : '一般成員'}）• 權重{' '}
                {contributor.trustWeight.toFixed(1)}x
              </span>
            )}
          </div>

          <ol className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
            {[
              ['1. 三層詞彙隔離', '個人手語（單動作可定 1–5 詞）獨立保存；公開提案先進社群沙盒，避免未驗證詞污染正式詞庫。'],
              ['2. 平衡信譽評分', '採輕量信譽權重（1.0x–1.5x），讓詞彙評分差距不懸殊，同時仍可壓制惡意洗榜。'],
              ['3. 單人單票去重與限流', '每人每詞僅計 1 票（改立場覆寫不疊加），投票每分鐘上限 15 次、短中期新詞提案每小時上限 30 筆。'],
              ['4. 正式詞彙爭議鎖定', '單人否定不會刪除正式詞庫；需 ≥ 3 位獨立貢獻者達 60% 否定才轉爭議檢視。'],
              ['5. 動作與字元合法性檢核', '短中期不限靜態或動態動作形式（只要有手部入鏡即可錄製），僅攔截全空雜訊、重複亂碼與腳本攻擊。'],
              ['6. 完整版本快照與審計', '每次修改自動留存舊版快照於資料庫，所有投票與升降級公開記錄供查核回滾。'],
            ].map(([title, desc]) => (
              <li
                key={title}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3"
              >
                <p className="font-bold text-[var(--ink-primary)]">{title}</p>
                <p className="mt-1 text-[var(--ink-secondary)]">{desc}</p>
              </li>
            ))}
          </ol>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-base font-bold text-[var(--ink-primary)]">
              <ShieldAlert className="h-4 w-4 text-[var(--accent-nmm)]" aria-hidden="true" />
              即時資料庫審計日誌
            </h3>
            <button
              type="button"
              onClick={() => void onRefreshAudit()}
              className="min-h-[34px] rounded-lg border border-[var(--border-subtle)] px-2.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-muted)]"
            >
              重新整理
            </button>
          </div>

          <ul className="max-h-[420px] space-y-2 overflow-y-auto pr-1 text-xs">
            {logs.map((log) => (
              <li
                key={log.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 py-2.5"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)]">
                  <span className="font-semibold text-[var(--ink-primary)]">{log.actorName}</span>
                  <span className="tabular-nums">
                    {new Date(log.createdAt).toLocaleString('zh-TW', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <p className="mt-1 text-[var(--ink-primary)]">{log.summary}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>
      </div>
    </div>
  );
}

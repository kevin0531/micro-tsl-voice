'use client';

import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Hand, ShieldCheck, X } from 'lucide-react';
import { SignStudio } from './SignStudio';
import { LexiconBoard } from './LexiconBoard';
import { GovernanceAndIngest } from './GovernanceAndIngest';
import { installStaticApiFallback, isStaticExportMode } from '@/lib/static-api';
import type {
  AuditLogItem,
  ContributorProfile,
  ExternalSource,
  LexiconEntry,
  PersonalSlot,
} from '@/types/sign';

type TabKey = 'studio' | 'lexicon' | 'governance';

interface TslPlatformAppProps {
  initialEntries: LexiconEntry[];
  initialSources: ExternalSource[];
  initialLogs: AuditLogItem[];
}

export function TslPlatformApp({
  initialEntries,
  initialSources,
  initialLogs,
}: TslPlatformAppProps) {
  // In GitHub Pages static mode, intercept /api/* calls with localStorage-backed adapter + 0-token rule composer
  if (typeof window !== 'undefined' && isStaticExportMode()) {
    installStaticApiFallback(initialEntries);
  }

  const [activeTab, setActiveTab] = useState<TabKey>('studio');
  const [contributor, setContributor] = useState<ContributorProfile | null>(null);
  const [slots, setSlots] = useState<PersonalSlot[]>([]);
  const [entries, setEntries] = useState<LexiconEntry[]>(initialEntries);
  const [sources, setSources] = useState<ExternalSource[]>(initialSources);
  const [logs, setLogs] = useState<AuditLogItem[]>(initialLogs);

  const [politeNotice, setPoliteNotice] = useState<string>('');
  const [alertNotice, setAlertNotice] = useState<string>('');
  const [pendingRecaptureEntry, setPendingRecaptureEntry] = useState<LexiconEntry | null>(null);

  const announce = useCallback((msg: string) => {
    setAlertNotice('');
    setPoliteNotice(msg);
  }, []);

  const alertUser = useCallback((msg: string) => {
    setPoliteNotice('');
    setAlertNotice(msg);
  }, []);

  useEffect(() => {
    if (!politeNotice) return;
    const t = setTimeout(() => setPoliteNotice(''), 5500);
    return () => clearTimeout(t);
  }, [politeNotice]);

  const isCurator = contributor?.role === 'curator';
  const pendingReviewCount = entries.filter(
    (e) => e.status === 'community_staging' || e.status === 'disputed'
  ).length;

  const refreshAudit = useCallback(async () => {
    const res = await fetch('/api/audit');
    if (res.ok) {
      const d = (await res.json()) as {
        contributor: ContributorProfile;
        logs: AuditLogItem[];
        sources: ExternalSource[];
      };
      setContributor(d.contributor);
      setLogs(d.logs);
      setSources(d.sources);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [slotsRes, lexRes] = await Promise.all([
        fetch('/api/slots'),
        fetch('/api/lexicon?sort=top_votes'),
      ]);
      let nextRole: 'member' | 'curator' = 'member';
      if (slotsRes.ok) {
        const d = (await slotsRes.json()) as {
          contributor: ContributorProfile;
          slots: PersonalSlot[];
        };
        setContributor(d.contributor);
        setSlots(d.slots);
        nextRole = d.contributor.role;
      }
      if (lexRes.ok) {
        const d = (await lexRes.json()) as { entries: LexiconEntry[] };
        setEntries(d.entries);
      }
      if (nextRole === 'curator') {
        await refreshAudit();
      } else {
        setLogs([]);
        setSources([]);
      }
    } catch {
      // Keep initial SSR data if offline
    }
  }, [refreshAudit]);

  const handleContributorUpdated = useCallback(
    (next: ContributorProfile) => {
      setContributor(next);
      if (next.role === 'curator') {
        void refreshAudit();
      } else {
        setLogs([]);
        setSources([]);
        setActiveTab((cur) => (cur === 'governance' ? 'studio' : cur));
      }
    },
    [refreshAudit]
  );

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  return (
    <div
      className={
        activeTab === 'studio'
          ? 'flex h-[100dvh] flex-col overflow-hidden lg:h-auto lg:min-h-screen lg:overflow-visible'
          : 'flex min-h-screen flex-col'
      }
    >
      <a href="#main-content" className="skip-link visually-hidden">
        跳至主要內容
      </a>

      {/* Site Header: ultra-slim single row (~46px) on mobile so both split halves get max height; full header on sm+/desktop */}
      <header className="sticky top-0 z-30 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-2.5 py-1.5 sm:flex-wrap sm:gap-3 sm:px-6 sm:py-3">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-sign)] text-white sm:h-10 sm:w-10">
              <Hand className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="flex items-center gap-1.5 text-sm font-bold tracking-tight text-[var(--ink-primary)] sm:flex-wrap sm:gap-2 sm:text-lg">
                <span className="truncate sm:hidden">微台灣手語</span>
                <span className="hidden sm:inline">微台灣手語｜手語轉文字、即時語音發聲</span>
                {contributor?.role === 'curator' && (
                  <span className="hidden rounded-full bg-[var(--accent-nmm-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--accent-nmm)] sm:inline">
                    詞庫管理員
                  </span>
                )}
              </h1>
              <p className="hidden text-[11px] text-[var(--ink-secondary)] sm:block">
                台灣手語・英文・數字跨裝置即時溝通｜不存影音檔・純骨架參數
              </p>
            </div>
          </div>

          <nav aria-label="主要功能導覽" className="flex shrink-0 items-center gap-1 rounded-xl bg-[var(--bg-muted)] p-0.5 sm:p-1">
            {(
              [
                { id: 'studio' as const, label: '即時翻譯台', shortLabel: '翻譯', icon: Hand },
                { id: 'lexicon' as const, label: '台灣手語詞庫', shortLabel: '詞庫', icon: BookOpen },
                ...(isCurator
                  ? [
                      {
                        id: 'governance' as const,
                        label:
                          pendingReviewCount > 0
                            ? `管理員後台 (${pendingReviewCount})`
                            : '管理員後台',
                        shortLabel: pendingReviewCount > 0 ? `管理(${pendingReviewCount})` : '管理',
                        icon: ShieldCheck,
                      },
                    ]
                  : []),
              ]
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex min-h-[34px] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2.5 text-xs font-bold transition-colors sm:min-h-[40px] sm:gap-1.5 sm:px-3.5 sm:text-sm ${
                    active
                      ? 'bg-[var(--bg-surface)] text-[var(--accent-sign)] shadow-xs'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" aria-hidden="true" />
                  <span className="sm:hidden">{tab.shortLabel}</span>
                  <span className="hidden sm:inline">{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Live status announcer (no visual duplicate toast on Studio since Camera has its own auxiliary subtitle!) */}
      <div className="pointer-events-none fixed bottom-4 right-4 left-4 z-50 flex flex-col items-end gap-2 sm:left-auto sm:w-full sm:max-w-md">
        <div
          aria-live="polite"
          aria-atomic="true"
          className={
            politeNotice && activeTab !== 'studio'
              ? 'pointer-events-auto w-full'
              : 'visually-hidden'
          }
        >
          {politeNotice && activeTab !== 'studio' ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--accent-sign)] bg-[#142622] px-4 py-3 text-xs font-semibold text-white shadow-xl">
              <span>{politeNotice}</span>
              <button
                type="button"
                onClick={() => setPoliteNotice('')}
                aria-label="關閉通知"
                className="shrink-0 rounded p-1 text-white/80 hover:bg-white/15 hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            politeNotice
          )}
        </div>

        {alertNotice && (
          <div
            role="alert"
            className="pointer-events-auto flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--accent-reject)] bg-[var(--accent-reject)] px-4 py-3 text-xs font-semibold text-white shadow-xl"
          >
            <span>{alertNotice}</span>
            <button
              type="button"
              onClick={() => setAlertNotice('')}
              aria-label="關閉警示"
              className="shrink-0 rounded p-1 text-white/80 hover:bg-white/15 hover:text-white"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {/* Main Content (fixed split-screen container on mobile Studio; normal scroll on Lexicon/Admin & Desktop) */}
      <main
        id="main-content"
        tabIndex={-1}
        className={
          activeTab === 'studio'
            ? 'mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col overflow-hidden lg:block lg:overflow-visible lg:px-6 lg:py-4'
            : 'mx-auto w-full max-w-7xl flex-1 px-3 py-2.5 sm:px-6 sm:py-4'
        }
      >
        {activeTab === 'studio' && (
          <SignStudio
            contributor={contributor}
            slots={slots}
            lexiconEntries={entries}
            pendingRecaptureEntry={pendingRecaptureEntry}
            onClearPendingRecapture={() => setPendingRecaptureEntry(null)}
            onRefreshAll={refreshAll}
            onEntriesUpdated={setEntries}
            onSlotsUpdated={setSlots}
            onAnnounce={announce}
            onAlert={alertUser}
          />
        )}
        {activeTab === 'lexicon' && (
          <LexiconBoard
            contributor={contributor}
            entries={entries}
            slots={slots}
            onContributorUpdated={handleContributorUpdated}
            onEntriesUpdated={setEntries}
            onSlotsUpdated={setSlots}
            onRecaptureEntry={(entry) => {
              setPendingRecaptureEntry(entry);
              setActiveTab('studio');
            }}
            onAnnounce={announce}
            onAlert={alertUser}
          />
        )}
        {activeTab === 'governance' && isCurator && (
          <GovernanceAndIngest
            contributor={contributor}
            entries={entries}
            logs={logs}
            sources={sources}
            onEntriesUpdated={setEntries}
            onRefreshAudit={refreshAudit}
            onAnnounce={announce}
            onAlert={alertUser}
          />
        )}
      </main>

      {/* Footer explaining TSL linguistics & zero-media privacy (hidden on mobile Studio so fixed split gets 100% height) */}
      <footer
        className={`mt-8 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] ${
          activeTab === 'studio' ? 'hidden lg:block' : ''
        }`}
      >
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-5 text-xs text-[var(--ink-secondary)] sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>
            台灣手語是一套完整的自然語言，結合<strong>手形、位置、動作、臉部表情與身體姿態</strong>。
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="font-medium text-[var(--ink-primary)]">
              不存影音檔 • 端側 0 Token 骨架辨識 • 詞庫審查防破壞
            </p>
            <span className="text-[11px] text-[var(--ink-secondary)]/70">
              Vibe coded by 小凱 (2026)
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}

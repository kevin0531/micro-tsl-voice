'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Code2,
  Download,
  Edit3,
  KeyRound,
  Loader2,
  Plus,
  Search,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import { buildMotionSample, normalizeRawFrame } from '@/lib/sign/features';
import { HAND_CONNECTIONS, TslMediaPipeTracker } from '@/lib/sign/mediapipe-tracker';
import { SkeletonPreview } from './SkeletonPreview';
import type {
  ContributorProfile,
  LexiconEntry,
  NormalizedSignFrame,
  PersonalSlot,
  SignRegion,
} from '@/types/sign';

interface LexiconBoardProps {
  contributor: ContributorProfile | null;
  entries: LexiconEntry[];
  slots: PersonalSlot[];
  onContributorUpdated: (contributor: ContributorProfile) => void;
  onEntriesUpdated: (entries: LexiconEntry[]) => void;
  onSlotsUpdated: (slots: PersonalSlot[]) => void;
  onRecaptureEntry: (entry: LexiconEntry) => void;
  onAnnounce: (msg: string) => void;
  onAlert: (msg: string) => void;
}

const STATUS_META = {
  verified: { label: '已驗證正式詞庫', cls: 'bg-[var(--accent-sign-soft)] text-[var(--accent-sign)]' },
  community_staging: { label: '社群沙盒審核中', cls: 'bg-[var(--accent-nmm-soft)] text-[var(--accent-nmm)]' },
  disputed: { label: '爭議檢視鎖定中', cls: 'bg-[var(--accent-reject-soft)] text-[var(--accent-reject)]' },
  archived: { label: '已歸檔', cls: 'bg-[var(--bg-muted)] text-[var(--ink-secondary)]' },
} as const;

const REGION_LABEL: Record<SignRegion, string> = {
  general: '全台通用',
  north: '北部慣用',
  central: '中部慣用',
  south: '南部慣用',
};

export function LexiconBoard({
  contributor,
  entries,
  slots,
  onContributorUpdated,
  onEntriesUpdated,
  onSlotsUpdated,
  onRecaptureEntry,
  onAnnounce,
  onAlert,
}: LexiconBoardProps) {
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<'all' | 'tsl' | 'digits' | 'english'>('tsl');
  const [statusFilter, setStatusFilter] = useState<'all' | 'verified' | 'community_staging' | 'disputed'>('all');
  const [sortMode, setSortMode] = useState<'top_votes' | 'newest' | 'disputed'>('top_votes');
  const [synonymDrafts, setSynonymDrafts] = useState<Record<number, string>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [selectedSkeletonIdx, setSelectedSkeletonIdx] = useState<Record<number, number>>({});
  const [curatorPasscode, setCuratorPasscode] = useState('TSL-ADMIN-2026');
  const [roleError, setRoleError] = useState('');

  // In-place Skeleton Editor Modal state (direct camera capture without leaving Lexicon tab!)
  const skeletonModalRef = useRef<HTMLDialogElement | null>(null);
  const modalVideoRef = useRef<HTMLVideoElement | null>(null);
  const modalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const modalStreamRef = useRef<MediaStream | null>(null);
  const modalTrackerRef = useRef<TslMediaPipeTracker | null>(null);
  const modalRafRef = useRef<number>(0);
  const modalCaptureRef = useRef<NormalizedSignFrame[]>([]);
  const modalCapturingFlagRef = useRef<boolean>(false);

  const [skeletonEditEntryId, setSkeletonEditEntryId] = useState<number | null>(null);
  const [skeletonEditSlotIdx, setSkeletonEditSlotIdx] = useState<number>(0);
  const [modalCameraReady, setModalCameraReady] = useState(false);
  const [modalCameraLoading, setModalCameraLoading] = useState(false);
  const [modalCountdown, setModalCountdown] = useState(0);
  const [modalCapturing, setModalCapturing] = useState(false);
  const [modalStatusText, setModalStatusText] = useState('');
  const [autoAdvanceMissing, setAutoAdvanceMissing] = useState(true);

  // Native dialogs
  const newEntryDialogRef = useRef<HTMLDialogElement | null>(null);
  const editEntryDialogRef = useRef<HTMLDialogElement | null>(null);
  const jsonDialogRef = useRef<HTMLDialogElement | null>(null);
  const roleDialogRef = useRef<HTMLDialogElement | null>(null);

  const isCurator = contributor?.role === 'curator';
  const activeSkeletonEntry =
    skeletonEditEntryId !== null
      ? entries.find((e) => e.id === skeletonEditEntryId) ?? null
      : null;

  const missingEnglishEntries = entries
    .filter((e) => e.category === '英文（固定）' && (e.canonicalMotions?.length ?? 0) === 0)
    .sort((a, b) => a.term.localeCompare(b.term));

  const nextMissingInSameCategory = activeSkeletonEntry
    ? entries
        .filter(
          (e) =>
            e.category === activeSkeletonEntry.category &&
            e.id !== activeSkeletonEntry.id &&
            (e.canonicalMotions?.length ?? 0) === 0
        )
        .sort((a, b) =>
          activeSkeletonEntry.category === '數字（固定）'
            ? Number(a.term) - Number(b.term)
            : a.term.localeCompare(b.term)
        )[0] ?? null
    : null;

  const stopModalCamera = useCallback(() => {
    cancelAnimationFrame(modalRafRef.current);
    modalCapturingFlagRef.current = false;
    setModalCapturing(false);
    setModalCountdown(0);
    if (modalStreamRef.current) {
      for (const t of modalStreamRef.current.getTracks()) t.stop();
      modalStreamRef.current = null;
    }
    if (modalVideoRef.current) {
      modalVideoRef.current.srcObject = null;
    }
    setModalCameraReady(false);
  }, []);

  useEffect(() => {
    return () => {
      cancelAnimationFrame(modalRafRef.current);
      if (modalStreamRef.current) {
        for (const t of modalStreamRef.current.getTracks()) t.stop();
      }
      modalTrackerRef.current?.close();
    };
  }, []);

  const startModalCamera = useCallback(async () => {
    if (modalStreamRef.current && modalCameraReady) return true;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setModalStatusText('此瀏覽器無法開啟攝影機，請檢查相機權限。');
      return false;
    }
    setModalCameraLoading(true);
    setModalStatusText('正在啟動鏡頭與端側骨架模型（0 token）…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      modalStreamRef.current = stream;
      if (!modalTrackerRef.current) {
        modalTrackerRef.current = new TslMediaPipeTracker();
      }
      await modalTrackerRef.current.init();

      const video = modalVideoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
      }
      setModalCameraReady(true);
      setModalStatusText('鏡頭已就緒！選擇「重拍覆蓋」或「新增骨架」即可直接寫入詞彙庫。');

      let lastTs = 0;
      const loop = (now: number) => {
        modalRafRef.current = requestAnimationFrame(loop);
        if (now - lastTs < 55) return;
        lastTs = now;
        const v = modalVideoRef.current;
        const tracker = modalTrackerRef.current;
        const canvas = modalCanvasRef.current;
        if (!v || !tracker || v.readyState < 2) return;
        const out = tracker.detectForVideo(v, now);
        if (!out) return;

        if (canvas) {
          const w = v.videoWidth || 640;
          const h = v.videoHeight || 480;
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.clearRect(0, 0, w, h);
            for (const hand of out.handsForDraw) {
              ctx.strokeStyle = '#0f6b5e';
              ctx.lineWidth = 3;
              for (const [a, b] of HAND_CONNECTIONS) {
                const pa = hand[a];
                const pb = hand[b];
                if (!pa || !pb) continue;
                ctx.beginPath();
                ctx.moveTo(pa.x * w, pa.y * h);
                ctx.lineTo(pb.x * w, pb.y * h);
                ctx.stroke();
              }
              ctx.fillStyle = '#ffffff';
              for (const p of hand) {
                ctx.beginPath();
                ctx.arc(p.x * w, p.y * h, 3.2, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }
        }

        if (modalCapturingFlagRef.current) {
          modalCaptureRef.current.push(normalizeRawFrame(out.raw, 0));
        }
      };
      modalRafRef.current = requestAnimationFrame(loop);
      return true;
    } catch (err) {
      setModalStatusText(
        err instanceof Error ? `啟動鏡頭失敗：${err.message}` : '啟動鏡頭失敗，請確認相機權限。'
      );
      return false;
    } finally {
      setModalCameraLoading(false);
    }
  }, [modalCameraReady]);

  const openDirectSkeletonEditor = (entry: LexiconEntry, initialIdx = 0) => {
    setSkeletonEditEntryId(entry.id);
    setSkeletonEditSlotIdx(Math.min(initialIdx, Math.max(0, (entry.canonicalMotions?.length ?? 1) - 1)));
    setModalStatusText('點擊「重拍覆蓋」或「新增骨架」將自動開啟鏡頭擷取純字符骨架參數。');
    skeletonModalRef.current?.showModal();
    void startModalCamera();
  };

  const closeDirectSkeletonEditor = () => {
    stopModalCamera();
    skeletonModalRef.current?.close();
    setSkeletonEditEntryId(null);
  };

  const captureAndSaveDirectSkeleton = async (mode: 'replace' | 'append') => {
    if (!activeSkeletonEntry) return;
    const ready = await startModalCamera();
    if (!ready) return;

    setModalCountdown(3);
    setModalStatusText(`準備拍攝「${activeSkeletonEntry.term}」，請在倒數結束時比出手勢…`);
    for (let c = 3; c >= 1; c -= 1) {
      setModalCountdown(c);
      await new Promise((r) => setTimeout(r, 620));
    }
    setModalCountdown(0);
    modalCaptureRef.current = [];
    modalCapturingFlagRef.current = true;
    setModalCapturing(true);
    setModalStatusText(`正在擷取「${activeSkeletonEntry.term}」純字符骨架參數（約 1.6 秒）…`);

    const startMs = Date.now();
    await new Promise((r) => setTimeout(r, 1650));
    modalCapturingFlagRef.current = false;
    setModalCapturing(false);

    const captured = modalCaptureRef.current;
    if (captured.length < 4) {
      setModalStatusText('未偵測到足夠的手部骨架，請確認手部在畫面中後再試一次。');
      return;
    }

    const newSample = buildMotionSample(
      captured,
      Date.now() - startMs,
      `direct-${activeSkeletonEntry.id}-${Date.now()}`
    );

    const body =
      mode === 'replace'
        ? {
            replaceMotionIndex: skeletonEditSlotIdx,
            replaceMotion: newSample,
            changeNote: `於詞庫直接重拍覆蓋「${activeSkeletonEntry.term}」骨架 #${skeletonEditSlotIdx + 1}`,
          }
        : {
            appendMotion: newSample,
            changeNote: `於詞庫直接新增「${activeSkeletonEntry.term}」骨架`,
          };

    const res = await fetch(`/api/lexicon/${activeSkeletonEntry.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as {
      entry?: LexiconEntry;
      entries?: LexiconEntry[];
      error?: string;
    };
    if (!res.ok) {
      setModalStatusText(data.error ?? '更新骨架失敗。');
      onAlert(data.error ?? '更新骨架失敗。');
      return;
    }
    if (data.entries) onEntriesUpdated(data.entries);
    const totalNow = data.entry?.canonicalMotions?.length ?? 1;
    if (mode === 'append') {
      setSkeletonEditSlotIdx(Math.max(0, totalNow - 1));
    }
    const okMsg =
      mode === 'replace'
        ? `已直接更新「${activeSkeletonEntry.term}」骨架 #${skeletonEditSlotIdx + 1}（共 ${totalNow} / 3 組）！`
        : `已為「${activeSkeletonEntry.term}」新增骨架（目前 ${totalNow} / 3 組）！`;
    onAnnounce(okMsg);

    // If auto-advance is enabled and there is another unrecorded entry in the same category (e.g. C -> D -> E ... -> Z),
    // automatically step to the next missing entry while keeping the camera open!
    if (autoAdvanceMissing && data.entries) {
      const nextUnrecorded = data.entries
        .filter(
          (e) =>
            e.category === activeSkeletonEntry.category &&
            e.id !== activeSkeletonEntry.id &&
            (e.canonicalMotions?.length ?? 0) === 0
        )
        .sort((a, b) =>
          activeSkeletonEntry.category === '數字（固定）'
            ? Number(a.term) - Number(b.term)
            : a.term.localeCompare(b.term)
        )[0];

      if (nextUnrecorded) {
        setSkeletonEditEntryId(nextUnrecorded.id);
        setSkeletonEditSlotIdx(0);
        setModalStatusText(
          `${okMsg} 已自動切換到下一個待拍詞條「${nextUnrecorded.term}」，鏡頭維持開啟可直接拍！`
        );
        return;
      }
    }

    setModalStatusText(okMsg);
  };

  const switchRole = async (targetRole: 'member' | 'curator', passcode?: string) => {
    setRoleError('');
    const res = await fetch('/api/role', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: targetRole, passcode }),
    });
    const data = (await res.json()) as {
      contributor?: ContributorProfile;
      message?: string;
      error?: string;
    };
    if (!res.ok) {
      setRoleError(data.error ?? '切換角色失敗。');
      return;
    }
    if (data.contributor) onContributorUpdated(data.contributor);
    roleDialogRef.current?.close();
    onAnnounce(data.message ?? '角色權限已更新。');
  };

  const removeEntrySkeleton = async (entry: LexiconEntry, motionIndex: number) => {
    const res = await fetch(`/api/lexicon/${entry.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        removeMotionIndex: motionIndex,
        changeNote: `刪除「${entry.term}」第 ${motionIndex + 1} 組骨架參數`,
      }),
    });
    const data = (await res.json()) as { entries?: LexiconEntry[]; error?: string };
    if (!res.ok) {
      onAlert(data.error ?? '刪除骨架失敗。');
      return;
    }
    if (data.entries) onEntriesUpdated(data.entries);
    setSelectedSkeletonIdx((prev) => ({ ...prev, [entry.id]: 0 }));
    onAnnounce(`已移除「${entry.term}」的第 ${motionIndex + 1} 組骨架參數。`);
  };

  const reviewEntry = async (entry: LexiconEntry, action: 'approve' | 'reject' | 'extend_7d') => {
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
      onAlert(data.error ?? '審查操作失敗。');
      return;
    }
    if (data.entries) onEntriesUpdated(data.entries);
    onAnnounce(data.message ?? '已完成審查。');
  };

  const deleteLexiconEntry = async (entry: LexiconEntry) => {
    const res = await fetch(`/api/lexicon/${entry.id}`, { method: 'DELETE' });
    const data = (await res.json()) as {
      entries?: LexiconEntry[];
      message?: string;
      error?: string;
    };
    if (!res.ok) {
      onAlert(data.error ?? '刪除詞條失敗。');
      return;
    }
    setConfirmDeleteId(null);
    if (data.entries) onEntriesUpdated(data.entries);
    onAnnounce(data.message ?? `已刪除詞條「${entry.term}」。`);
  };

  // Create form state
  const [newTerm, setNewTerm] = useState('');
  const [newMeaning, setNewMeaning] = useState('');
  const [newCategory, setNewCategory] = useState('日常問候');
  const [newRegion, setNewRegion] = useState<SignRegion>('general');
  const [newHandshape, setNewHandshape] = useState('');
  const [newLocation, setNewLocation] = useState('');
  const [newMovement, setNewMovement] = useState('');
  const [newNmm, setNewNmm] = useState('');
  const [newSynonymsText, setNewSynonymsText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Edit entry state
  const [editingEntry, setEditingEntry] = useState<LexiconEntry | null>(null);
  const [editTerm, setEditTerm] = useState('');
  const [editMeaning, setEditMeaning] = useState('');
  const [editHandshape, setEditHandshape] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editMovement, setEditMovement] = useState('');
  const [editNmm, setEditNmm] = useState('');
  const [editNote, setEditNote] = useState('');

  const [jsonModalTitle, setJsonModalTitle] = useState('');
  const [jsonModalContent, setJsonModalContent] = useState('');

  // Client-side filter + sort preserving 即時最高票優先 (and natural numeric/alpha sort for fixed digits/English)
  const filtered = entries
    .filter((e) => {
      if (groupFilter === 'digits' && e.category !== '數字（固定）') return false;
      if (groupFilter === 'english' && e.category !== '英文（固定）') return false;
      if (groupFilter === 'tsl' && (e.category === '數字（固定）' || e.category === '英文（固定）')) {
        return false;
      }
      if (statusFilter !== 'all' && e.status !== statusFilter) return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        const inTerm = e.term.toLowerCase().includes(q) || e.meaning.toLowerCase().includes(q);
        const inSyn = e.synonyms.some((s) => s.synonymTerm.toLowerCase().includes(q));
        if (!inTerm && !inSyn) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (groupFilter === 'digits') return Number(a.term) - Number(b.term);
      if (groupFilter === 'english') return a.term.localeCompare(b.term);
      if (sortMode === 'newest') return b.createdAt.localeCompare(a.createdAt);
      if (sortMode === 'disputed') {
        return (
          (b.status === 'disputed' ? 1 : 0) - (a.status === 'disputed' ? 1 : 0) ||
          b.weightedRejectVotes - a.weightedRejectVotes
        );
      }
      return b.netScore - a.netScore || b.weightedConfirmVotes - a.weightedConfirmVotes;
    });

  const castVote = async (
    targetType: 'entry' | 'synonym',
    targetId: number,
    voteType: 'confirm' | 'synonym_up' | 'reject',
    reason = ''
  ) => {
    const res = await fetch('/api/votes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetType, targetId, voteType, reason }),
    });
    const data = (await res.json()) as { entries?: LexiconEntry[]; message?: string; error?: string };
    if (!res.ok) {
      onAlert(data.error ?? '投票未成功。');
      return;
    }
    if (data.entries) onEntriesUpdated(data.entries);
    onAnnounce(data.message ?? '已完成評分，列表已依即時最高票重排。');
  };

  const addSynonym = async (entryId: number) => {
    const synTerm = (synonymDrafts[entryId] ?? '').trim();
    if (!synTerm) return;
    const res = await fetch(`/api/lexicon/${entryId}/synonyms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ synonymTerm: synTerm }),
    });
    const data = (await res.json()) as { entries?: LexiconEntry[]; error?: string };
    if (!res.ok) {
      onAlert(data.error ?? '新增近義詞失敗。');
      return;
    }
    if (data.entries) onEntriesUpdated(data.entries);
    setSynonymDrafts((prev) => ({ ...prev, [entryId]: '' }));
    onAnnounce(`已新增近義詞「${synTerm}」並納入最高票排序。`);
  };

  const createEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const initialSynonyms = newSynonymsText
        .split(/[,，、]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4);

      const res = await fetch('/api/lexicon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          term: newTerm,
          meaning: newMeaning,
          category: newCategory,
          region: newRegion,
          handshapeNote: newHandshape,
          locationNote: newLocation,
          movementNote: newMovement,
          nmmNote: newNmm,
          initialSynonyms,
        }),
      });
      const data = (await res.json()) as {
        entries?: LexiconEntry[];
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        onAlert(data.error ?? '新增詞彙失敗。');
        return;
      }
      if (data.entries) onEntriesUpdated(data.entries);
      newEntryDialogRef.current?.close();
      setNewTerm('');
      setNewMeaning('');
      setNewHandshape('');
      setNewLocation('');
      setNewMovement('');
      setNewNmm('');
      setNewSynonymsText('');
      onAnnounce(data.message ?? '已提案新台灣手語詞彙至社群沙盒。');
    } finally {
      setSubmitting(false);
    }
  };

  const openEditDialog = (entry: LexiconEntry) => {
    setEditingEntry(entry);
    setEditTerm(entry.term);
    setEditMeaning(entry.meaning);
    setEditHandshape(entry.handshapeNote);
    setEditLocation(entry.locationNote);
    setEditMovement(entry.movementNote);
    setEditNmm(entry.nmmNote);
    setEditNote('補充台灣手語比法與表情參數');
    editEntryDialogRef.current?.showModal();
  };

  const submitEditEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEntry) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/lexicon/${editingEntry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          term: editTerm,
          meaning: editMeaning,
          handshapeNote: editHandshape,
          locationNote: editLocation,
          movementNote: editMovement,
          nmmNote: editNmm,
          changeNote: editNote,
        }),
      });
      const data = (await res.json()) as { entries?: LexiconEntry[]; error?: string };
      if (!res.ok) {
        onAlert(data.error ?? '更新詞彙定義失敗。');
        return;
      }
      if (data.entries) onEntriesUpdated(data.entries);
      editEntryDialogRef.current?.close();
      onAnnounce(`已更新詞彙「${editTerm}」定義並寫入版本快照。`);
    } finally {
      setSubmitting(false);
    }
  };

  const setEntrySpecialAction = async (
    entry: LexiconEntry,
    nextAction: 'clear_screen_3x' | 'backspace_last' | null
  ) => {
    const labelMap = {
      clear_screen_3x: '比一次即清除翻譯句子與發聲畫面',
      backspace_last: '比一次即退回一個字／字詞',
    } as const;
    const res = await fetch(`/api/lexicon/${entry.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        specialAction: nextAction,
        changeNote: nextAction
          ? `啟用特殊觸發：${labelMap[nextAction]}`
          : '取消特殊觸發設定',
      }),
    });
    const data = (await res.json()) as { entries?: LexiconEntry[]; error?: string };
    if (!res.ok) {
      onAlert(data.error ?? '更新特殊觸發設定失敗。');
      return;
    }
    if (data.entries) onEntriesUpdated(data.entries);
    onAnnounce(
      nextAction
        ? `已為「${entry.term}」啟用特殊觸發：${labelMap[nextAction]}。`
        : `已取消「${entry.term}」的特殊觸發功能。`
    );
  };

  const loadIntoMySlot = async (entry: LexiconEntry) => {
    const nextIdx = slots.length === 0 ? 1 : Math.max(...slots.map((s) => s.slotIndex)) + 1;
    const combinedTerms = [
      entry.topDisplayTerm,
      entry.term,
      ...entry.synonyms.map((s) => s.synonymTerm),
    ].filter((v, i, arr) => arr.indexOf(v) === i).slice(0, 5);

    const res = await fetch(`/api/slots/${nextIdx}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        terms: combinedTerms,
        meaning: entry.meaning,
        style: entry.style,
        region: entry.region,
        nmmHint: entry.nmmNote,
        samples: entry.canonicalMotions.slice(0, 3),
        linkedLexiconId: entry.id,
      }),
    });
    const data = (await res.json()) as { slots?: PersonalSlot[]; error?: string };
    if (!res.ok) {
      onAlert(data.error ?? '加入個人手語清單失敗。');
      return;
    }
    if (data.slots) onSlotsUpdated(data.slots);
    onAnnounce(`已將「${combinedTerms.join(' / ')}」加入你的自訂手語 #${nextIdx}（共 ${combinedTerms.length} 詞）。`);
  };

  return (
    <section className="flex flex-col gap-5" aria-label="台灣手語詞彙庫與社群投票">
      {/* Header & Controls */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[var(--ink-primary)]">
              台灣手語詞彙庫（最高票優先排序）
            </h2>
            <p className="text-xs text-[var(--ink-secondary)]">
              高票詞彙與近義詞即時排在前面，加速組句確認；一般用戶新提案會先保留 7 天，經管理員審查通過後正式收錄。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isCurator ? (
              <button
                type="button"
                onClick={() => void switchRole('member')}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--accent-nmm)] bg-[var(--accent-nmm-soft)] px-3.5 text-xs font-bold text-[var(--accent-nmm)] hover:opacity-90"
              >
                <KeyRound className="h-4 w-4" aria-hidden="true" />
                詞庫管理員（可刪除）• 切回一般成員
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setRoleError('');
                  roleDialogRef.current?.showModal();
                }}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-white px-3.5 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]"
              >
                <KeyRound className="h-4 w-4 text-[var(--accent-nmm)]" aria-hidden="true" />
                切換詞庫管理員權限
              </button>
            )}
            <button
              type="button"
              onClick={() => newEntryDialogRef.current?.showModal()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[var(--accent-sign)] px-4 text-sm font-bold text-white hover:bg-[var(--accent-sign-hover)]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              提案新台灣手語詞彙
            </button>
          </div>
        </div>

        {/* Lexicon Category Tabs (TSL words vs Fixed Digits 0-10 vs Fixed English A-Z) */}
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="詞庫分類切換">
          {(
            [
              { id: 'tsl', label: '台灣手語詞彙' },
              { id: 'digits', label: '數字（固定 0–10）' },
              { id: 'english', label: '英文（固定 A–Z）' },
              { id: 'all', label: '全部詞庫' },
            ] as const
          ).map((g) => (
            <button
              key={g.id}
              type="button"
              aria-pressed={groupFilter === g.id}
              onClick={() => setGroupFilter(g.id)}
              className={`min-h-[36px] rounded-lg px-3 text-xs font-bold transition-colors ${
                groupFilter === g.id
                  ? 'bg-[var(--ink-primary)] text-white'
                  : 'border border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:bg-[var(--bg-muted)]'
              }`}
            >
              {g.label}
            </button>
          ))}
        </div>

        {/* Quick Batch Capture Bar when viewing Fixed English A-Z */}
        {groupFilter === 'english' && isCurator && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent-nmm)]/35 bg-[var(--accent-nmm-soft)] px-3.5 py-2.5 text-xs">
            <div>
              <span className="font-bold text-[var(--ink-primary)]">
                英文 A–Z 實拍進度：
                <span className="tabular-nums text-[var(--accent-sign)]">
                  {26 - missingEnglishEntries.length} / 26
                </span>
              </span>
              <span className="ml-2 text-[var(--ink-secondary)]">
                {missingEnglishEntries.length > 0
                  ? `尚餘 ${missingEnglishEntries.length} 個字母待拍攝你的比法（下一個：${missingEnglishEntries[0].term}）`
                  : '全部 26 個英文字母皆已完成實拍骨架！'}
              </span>
            </div>
            {missingEnglishEntries.length > 0 && (
              <button
                type="button"
                onClick={() => openDirectSkeletonEditor(missingEnglishEntries[0], 0)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[var(--accent-nmm)] px-3.5 text-xs font-bold text-white hover:opacity-90"
              >
                <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                開始連續拍攝（從 {missingEnglishEntries[0].term} 開始）
              </button>
            )}
          </div>
        )}

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
          <div className="relative sm:col-span-6">
            <label htmlFor="lex-search" className="visually-hidden">
              搜尋台灣手語詞彙或近義詞
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[var(--ink-secondary)]"
              aria-hidden="true"
            />
            <input
              id="lex-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜尋中文、英文、數字或近義詞…"
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] py-2 pl-9 pr-3 text-sm"
            />
          </div>

          <select
            aria-label="篩選驗證狀態"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as 'all' | 'verified' | 'community_staging' | 'disputed')
            }
            className="rounded-xl border border-[var(--border-subtle)] bg-white px-3 py-2 text-sm sm:col-span-3"
          >
            <option value="all">全部審核狀態</option>
            <option value="verified">已驗證正式詞庫</option>
            <option value="community_staging">社群沙盒審核中</option>
            <option value="disputed">爭議檢視中</option>
          </select>

          <select
            aria-label="排序方式"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as 'top_votes' | 'newest' | 'disputed')}
            className="rounded-xl border border-[var(--border-subtle)] bg-white px-3 py-2 text-sm font-semibold sm:col-span-3"
          >
            <option value="top_votes">排序：即時最高票優先</option>
            <option value="newest">排序：最新提案</option>
            <option value="disputed">排序：爭議檢視優先</option>
          </select>
        </div>
      </div>

      {/* Entries List */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {filtered.map((entry, idx) => {
          const badge = STATUS_META[entry.status];
          return (
            <article
              key={entry.id}
              className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
            >
              <div>
                {/* Top Header */}
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="tabular-nums rounded-md bg-[var(--ink-primary)] px-2 py-0.5 text-xs font-bold text-white">
                        #{idx + 1}
                      </span>
                      <h3 className="text-xl font-bold text-[var(--ink-primary)]">{entry.term}</h3>
                      {entry.topDisplayTerm !== entry.term && (
                        <span className="rounded-full bg-[var(--accent-sign)] px-2 py-0.5 text-[11px] font-semibold text-white">
                          目前最高票說法：{entry.topDisplayTerm}
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${badge.cls}`}>
                        {entry.status === 'verified' ? (
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        ) : entry.status === 'disputed' ? (
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                        )}
                        {entry.status === 'community_staging' && entry.daysRemaining !== null
                          ? `待審查・保留剩 ${entry.daysRemaining} 天`
                          : badge.label}
                      </span>
                      <span className="rounded-full bg-[var(--bg-muted)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">
                        {entry.category}
                      </span>
                      <span className="rounded-full bg-[var(--bg-muted)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">
                        {REGION_LABEL[entry.region]}
                      </span>
                      {entry.specialAction === 'clear_screen_3x' && (
                        <span className="rounded-full bg-[var(--accent-nmm)] px-2 py-0.5 font-bold text-white">
                          特殊觸發：清除翻譯畫面
                        </span>
                      )}
                      {entry.specialAction === 'backspace_last' && (
                        <span className="rounded-full bg-[var(--accent-nmm)] px-2 py-0.5 font-bold text-white">
                          特殊觸發：退回一個字／字詞
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Unified compact rating pill: 👍 | score | 👎 (click active again to toggle off) */}
                  <div
                    className="inline-flex shrink-0 items-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]"
                    role="group"
                    aria-label={`${entry.term} 評分`}
                  >
                    <button
                      type="button"
                      aria-pressed={entry.userVote === 'confirm'}
                      onClick={() => void castVote('entry', entry.id, 'confirm')}
                      title={entry.userVote === 'confirm' ? '再按一次取消認同' : '認同加分'}
                      className={`inline-flex min-h-[36px] items-center gap-1 px-2.5 text-xs font-bold transition-colors ${
                        entry.userVote === 'confirm'
                          ? 'bg-[var(--accent-sign)] text-white'
                          : 'text-[var(--accent-sign)] hover:bg-[var(--accent-sign-soft)]'
                      }`}
                    >
                      <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <span
                      className="tabular-nums min-w-[44px] px-2 text-center text-sm font-bold text-[var(--ink-primary)]"
                      title={`認同 ${entry.weightedConfirmVotes} / 否定 ${entry.weightedRejectVotes}`}
                    >
                      {entry.netScore}
                    </span>
                    <button
                      type="button"
                      aria-pressed={entry.userVote === 'reject'}
                      onClick={() => void castVote('entry', entry.id, 'reject')}
                      title={entry.userVote === 'reject' ? '再按一次取消否定' : '否定扣分'}
                      className={`inline-flex min-h-[36px] items-center gap-1 px-2.5 text-xs font-bold transition-colors ${
                        entry.userVote === 'reject'
                          ? 'bg-[var(--accent-reject)] text-white'
                          : 'text-[var(--accent-reject)] hover:bg-[var(--accent-reject-soft)]'
                      }`}
                    >
                      <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Skeleton Preview (supports up to 3 skeletons per entry) + TSL Linguistic Parameters */}
                <div className="mt-3 flex flex-col gap-3 sm:flex-row">
                  <div className="shrink-0">
                    {(() => {
                      const motions = entry.canonicalMotions ?? [];
                      const activeIdx = Math.min(
                        selectedSkeletonIdx[entry.id] ?? 0,
                        Math.max(0, motions.length - 1)
                      );
                      const activeMotion = motions[activeIdx] ?? null;
                      return (
                        <div className="flex flex-col gap-1.5">
                          <SkeletonPreview
                            motion={activeMotion}
                            width={148}
                            height={104}
                            label={`${entry.term} 匿名骨架參數 #${activeIdx + 1} 動作重播`}
                          />
                          <div className="flex items-center justify-between gap-1 text-[10px]">
                            <span className="tabular-nums font-semibold text-[var(--ink-secondary)]">
                              骨架 {motions.length} / 3
                            </span>
                            {motions.length > 0 && (
                              <div className="flex items-center gap-1">
                                {motions.map((m, mIdx) => (
                                  <span
                                    key={m.id || mIdx}
                                    className="inline-flex items-center overflow-hidden rounded border border-[var(--border-subtle)] bg-white"
                                  >
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setSelectedSkeletonIdx((prev) => ({
                                          ...prev,
                                          [entry.id]: mIdx,
                                        }))
                                      }
                                      className={`tabular-nums px-1.5 py-0.5 font-bold ${
                                        mIdx === activeIdx
                                          ? 'bg-[var(--accent-sign)] text-white'
                                          : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-muted)]'
                                      }`}
                                      title={`切換預覽骨架 #${mIdx + 1}`}
                                    >
                                      #{mIdx + 1}
                                    </button>
                                    {isCurator && (
                                      <button
                                        type="button"
                                        onClick={() => void removeEntrySkeleton(entry, mIdx)}
                                        aria-label={`刪除 ${entry.term} 骨架 ${mIdx + 1}`}
                                        title={`刪除此骨架 #${mIdx + 1}`}
                                        className="px-1 py-0.5 text-[var(--accent-reject)] hover:bg-[var(--accent-reject-soft)]"
                                      >
                                        ×
                                      </button>
                                    )}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                  <div className="flex-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    <p className="font-semibold text-[var(--ink-primary)]">{entry.meaning}</p>
                    {entry.handshapeNote && (
                      <p className="mt-1">
                        <strong className="text-[var(--ink-primary)]">手形：</strong>
                        {entry.handshapeNote}
                      </p>
                    )}
                    {entry.locationNote && (
                      <p>
                        <strong className="text-[var(--ink-primary)]">位置：</strong>
                        {entry.locationNote}
                      </p>
                    )}
                    {entry.movementNote && (
                      <p>
                        <strong className="text-[var(--ink-primary)]">動作：</strong>
                        {entry.movementNote}
                      </p>
                    )}
                    {entry.nmmNote && (
                      <p className="mt-0.5 text-[var(--accent-nmm)]">
                        <strong>非手控表情／姿態：</strong>
                        {entry.nmmNote}
                      </p>
                    )}
                  </div>
                </div>

                {/* Synonyms sorted by highest live vote first */}
                <div className="mt-3 rounded-xl bg-[var(--bg-paper)] p-3">
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-bold text-[var(--ink-primary)]">
                      近義詞投票（高票排前）
                    </span>
                    <span className="text-[11px] text-[var(--ink-secondary)]">
                      投完立即重排
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {entry.synonyms.length === 0 ? (
                      <span className="text-xs text-[var(--ink-secondary)]">尚無近義詞，歡迎補充。</span>
                    ) : (
                      entry.synonyms.map((syn, sIdx) => (
                        <div
                          key={syn.id}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs ${
                            sIdx === 0
                              ? 'border-[var(--accent-sign)] bg-[var(--accent-sign-soft)] font-semibold text-[var(--ink-primary)]'
                              : 'border-[var(--border-subtle)] bg-white text-[var(--ink-primary)]'
                          }`}
                        >
                          <span>{syn.synonymTerm}</span>
                          <span className="tabular-nums text-[11px] text-[var(--ink-secondary)]">
                            {syn.netScore}
                          </span>
                          <button
                            type="button"
                            onClick={() => void castVote('synonym', syn.id, 'synonym_up')}
                            aria-label={`支持近義詞 ${syn.synonymTerm}`}
                            className={`ml-0.5 rounded p-0.5 ${
                              syn.userVote === 'synonym_up'
                                ? 'bg-[var(--accent-sign)] text-white'
                                : 'text-[var(--accent-sign)] hover:bg-white'
                            }`}
                          >
                            <ThumbsUp className="h-3 w-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void castVote('synonym', syn.id, 'reject')}
                            aria-label={`否定近義詞 ${syn.synonymTerm}`}
                            className={`rounded p-0.5 ${
                              syn.userVote === 'reject'
                                ? 'bg-[var(--accent-reject)] text-white'
                                : 'text-[var(--accent-reject)] hover:bg-white'
                            }`}
                          >
                            <ThumbsDown className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Quick propose synonym */}
                  <div className="mt-2 flex gap-1.5">
                    <input
                      type="text"
                      maxLength={36}
                      aria-label={`為 ${entry.term} 新增近義詞`}
                      value={synonymDrafts[entry.id] ?? ''}
                      onChange={(e) =>
                        setSynonymDrafts((prev) => ({ ...prev, [entry.id]: e.target.value }))
                      }
                      placeholder="新增近義詞（中／英／數）…"
                      className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-white px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => void addSynonym(entry.id)}
                      className="min-h-[32px] rounded-lg bg-[var(--ink-primary)] px-3 text-xs font-semibold text-white hover:opacity-90"
                    >
                      新增近義
                    </button>
                  </div>
                </div>
              </div>

              {/* Special Trigger Checkboxes (「清除」3x clear screen & 「退回」backspace 1 word/char) */}
              {entry.category !== '數字（固定）' &&
                entry.category !== '英文（固定）' &&
                (isCurator ||
                  entry.term === '清除' ||
                  entry.term === '退回' ||
                  entry.specialAction !== null) && (
                  <div
                    className={`mt-3 flex flex-col gap-1.5 rounded-xl border px-3 py-2 text-xs transition-colors ${
                      entry.specialAction
                        ? 'border-[var(--accent-nmm)] bg-[var(--accent-nmm-soft)] text-[var(--ink-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--ink-secondary)]'
                    }`}
                  >
                    <span className="font-bold text-[var(--ink-primary)]">
                      特殊觸發（即時翻譯台）：
                    </span>
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={entry.specialAction === 'clear_screen_3x'}
                          onChange={(e) =>
                            void setEntrySpecialAction(
                              entry,
                              e.target.checked ? 'clear_screen_3x' : null
                            )
                          }
                          className="h-4 w-4 shrink-0 accent-[var(--accent-nmm)]"
                        />
                        <span>清除「翻譯句子與發聲」畫面</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={entry.specialAction === 'backspace_last'}
                          onChange={(e) =>
                            void setEntrySpecialAction(
                              entry,
                              e.target.checked ? 'backspace_last' : null
                            )
                          }
                          className="h-4 w-4 shrink-0 accent-[var(--accent-nmm)]"
                        />
                        <span>退回一個字／字詞</span>
                      </label>
                    </div>
                  </div>
                )}

              {/* Curator Review Bar for pending 7-day submissions or disputed entries */}
              {isCurator && (entry.status === 'community_staging' || entry.status === 'disputed') && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent-nmm)]/40 bg-[var(--accent-nmm-soft)] px-3 py-2 text-xs">
                  <span className="font-bold text-[var(--accent-nmm)]">
                    管理員審查{entry.daysRemaining !== null ? `（保留剩 ${entry.daysRemaining} 天）` : ''}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => void reviewEntry(entry, 'approve')}
                      className="min-h-[32px] rounded-lg bg-[var(--accent-sign)] px-3 font-bold text-white hover:bg-[var(--accent-sign-hover)]"
                    >
                      ✓ 通過進正式詞庫
                    </button>
                    <button
                      type="button"
                      onClick={() => void reviewEntry(entry, 'reject')}
                      className="min-h-[32px] rounded-lg bg-[var(--accent-reject)] px-3 font-bold text-white"
                    >
                      ✕ 退回下架
                    </button>
                  </div>
                </div>
              )}

              {/* Action Footer (streamlined: vote bar moved to header; direct in-place skeleton editing) */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(isCurator || (entry.category !== '數字（固定）' && entry.category !== '英文（固定）')) && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          openDirectSkeletonEditor(entry, selectedSkeletonIdx[entry.id] ?? 0)
                        }
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[var(--accent-sign)] px-3 text-xs font-bold text-white hover:bg-[var(--accent-sign-hover)]"
                      >
                        <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                        修改骨架（{entry.canonicalMotions?.length ?? 0}/3）
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditDialog(entry)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]"
                      >
                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        修改文字
                      </button>
                    </>
                  )}
                  {isCurator && (
                    confirmDeleteId === entry.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void deleteLexiconEntry(entry)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[var(--accent-reject)] px-2.5 text-xs font-bold text-white"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          確認刪除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[36px] rounded-lg border border-[var(--border-subtle)] px-2 text-xs text-[var(--ink-secondary)]"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(entry.id)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[var(--accent-reject)]/50 bg-[var(--accent-reject-soft)] px-2.5 text-xs font-semibold text-[var(--accent-reject)] hover:bg-[var(--accent-reject)] hover:text-white"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        刪除詞條
                      </button>
                    )
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {(isCurator || (entry.category !== '數字（固定）' && entry.category !== '英文（固定）')) && (
                    <button
                      type="button"
                      onClick={() => void loadIntoMySlot(entry)}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      帶入翻譯台
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setJsonModalTitle(`「${entry.term}」純字符參數（v${entry.version}）`);
                      setJsonModalContent(
                        JSON.stringify(
                          {
                            storagePolicy: 'text_and_landmark_parameters_only_zero_video',
                            id: entry.id,
                            term: entry.term,
                            topDisplayTerm: entry.topDisplayTerm,
                            style: entry.style,
                            region: entry.region,
                            parameters: {
                              handshapeNote: entry.handshapeNote,
                              locationNote: entry.locationNote,
                              movementNote: entry.movementNote,
                              nmmNote: entry.nmmNote,
                            },
                            skeletonCount: entry.canonicalMotions?.length ?? 0,
                            motionParamSummary: (entry.canonicalMotions ?? []).map((m, i) => ({
                              index: i + 1,
                              frameCount: m.frameCount,
                              nmmSummary: m.nmmSummary,
                              sampleVecDims: m.frames[0]?.vec.length,
                            })),
                          },
                          null,
                          2
                        )
                      );
                      jsonDialogRef.current?.showModal();
                    }}
                    aria-label={`檢視 ${entry.term} 純字符 JSON`}
                    className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--border-subtle)] px-2 text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-muted)]"
                  >
                    <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {/* Native <dialog>: Create New Lexicon Entry */}
      <dialog ref={newEntryDialogRef} aria-labelledby="new-lex-title">
        <form onSubmit={createEntry} className="p-5">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
            <h2 id="new-lex-title" className="text-lg font-bold text-[var(--ink-primary)]">
              提案新台灣手語詞彙（純字符比法參數）
            </h2>
            <button
              type="button"
              onClick={() => newEntryDialogRef.current?.close()}
              aria-label="關閉提案視窗"
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-[var(--bg-muted)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <p className="mt-2 rounded-lg bg-[var(--accent-nmm-soft)] px-3 py-2 text-xs text-[var(--accent-nmm)]">
            {isCurator
              ? '詞庫管理員新增詞彙將直接正式收錄進台灣手語詞彙庫。'
              : '一般用戶新增詞彙將先上架並保留一週（7 天），經管理員審查通過後才會正式收錄進台灣手語詞彙庫。'}
          </p>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="new-term" className="block text-xs font-semibold">
                詞彙名稱（中／英／數）*
              </label>
              <input
                id="new-term"
                required
                maxLength={36}
                value={newTerm}
                onChange={(e) => setNewTerm(e.target.value)}
                placeholder="例如：捷運、Wi-Fi、7-11"
                className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="new-cat" className="block text-xs font-semibold">
                分類
              </label>
              <select
                id="new-cat"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-white px-3 py-2 text-sm"
              >
                <option value="日常問候">日常問候</option>
                <option value="飲食生活">飲食生活</option>
                <option value="交通地點">交通地點</option>
                <option value="求助與醫療">求助與醫療</option>
                <option value="社群分享">社群分享</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="new-meaning" className="block text-xs font-semibold">
                語意與使用情境 *
              </label>
              <input
                id="new-meaning"
                required
                maxLength={200}
                value={newMeaning}
                onChange={(e) => setNewMeaning(e.target.value)}
                placeholder="簡要說明該手語在台灣日常的語意與用法"
                className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="new-region" className="block text-xs font-semibold">
                地區慣用
              </label>
              <select
                id="new-region"
                value={newRegion}
                onChange={(e) => setNewRegion(e.target.value as SignRegion)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-white px-3 py-2 text-sm"
              >
                <option value="general">全台通用</option>
                <option value="north">北部慣用</option>
                <option value="central">中部慣用</option>
                <option value="south">南部慣用</option>
              </select>
            </div>
            <div>
              <label htmlFor="new-hs" className="block text-xs font-semibold">
                手形說明
              </label>
              <input
                id="new-hs"
                value={newHandshape}
                onChange={(e) => setNewHandshape(e.target.value)}
                placeholder="例：右手比 5 或拇食相扣"
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="new-loc" className="block text-xs font-semibold">
                位置說明
              </label>
              <input
                id="new-loc"
                value={newLocation}
                onChange={(e) => setNewLocation(e.target.value)}
                placeholder="例：胸前中線／下巴前方"
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="new-mov" className="block text-xs font-semibold">
                動作軌跡
              </label>
              <input
                id="new-mov"
                value={newMovement}
                onChange={(e) => setNewMovement(e.target.value)}
                placeholder="例：往前輕點兩下"
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="new-nmm" className="block text-xs font-semibold">
                臉部表情與姿態（NMM）
              </label>
              <input
                id="new-nmm"
                value={newNmm}
                onChange={(e) => setNewNmm(e.target.value)}
                placeholder="例：挑眉疑問、搖頭否定"
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="new-syns" className="block text-xs font-semibold">
                同手語其他詞彙／近義詞（選填，逗號分隔，含主詞共最多 5 詞）
              </label>
              <input
                id="new-syns"
                value={newSynonymsText}
                onChange={(e) => setNewSynonymsText(e.target.value)}
                placeholder="例如：MRT, 地下鐵, 搭捷運, 捷運站"
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="mt-4 flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              onClick={() => newEntryDialogRef.current?.close()}
              className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] px-4 text-sm font-semibold"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] rounded-xl bg-[var(--accent-sign)] px-5 text-sm font-bold text-white"
            >
              {submitting ? '送出中…' : '送入社群沙盒'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Native <dialog>: Edit Existing Entry */}
      <dialog ref={editEntryDialogRef} aria-labelledby="edit-lex-title">
        <form onSubmit={submitEditEntry} className="p-5">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
            <h2 id="edit-lex-title" className="text-lg font-bold text-[var(--ink-primary)]">
              即時修改詞彙定義（自動保留歷史版本快照）
            </h2>
            <button
              type="button"
              onClick={() => editEntryDialogRef.current?.close()}
              aria-label="關閉修改視窗"
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-[var(--bg-muted)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-3 flex flex-col gap-3">
            <div>
              <label htmlFor="ed-term" className="block text-xs font-semibold">
                詞彙名稱（已驗證正式詞條須高信譽才可更名，一般建議新增近義詞）
              </label>
              <input
                id="ed-term"
                required
                value={editTerm}
                onChange={(e) => setEditTerm(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="ed-meaning" className="block text-xs font-semibold">
                定義說明
              </label>
              <input
                id="ed-meaning"
                required
                value={editMeaning}
                onChange={(e) => setEditMeaning(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                aria-label="手形說明"
                value={editHandshape}
                onChange={(e) => setEditHandshape(e.target.value)}
                placeholder="手形說明"
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
              <input
                aria-label="位置說明"
                value={editLocation}
                onChange={(e) => setEditLocation(e.target.value)}
                placeholder="位置說明"
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
              <input
                aria-label="動作軌跡"
                value={editMovement}
                onChange={(e) => setEditMovement(e.target.value)}
                placeholder="動作軌跡"
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
              <input
                aria-label="臉部表情與姿態"
                value={editNmm}
                onChange={(e) => setEditNmm(e.target.value)}
                placeholder="臉部表情與姿態（NMM）"
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="ed-note" className="block text-xs font-semibold">
                變更備註（將記錄於審計日誌）
              </label>
              <input
                id="ed-note"
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="mt-4 flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              onClick={() => editEntryDialogRef.current?.close()}
              className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] px-4 text-sm font-semibold"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] rounded-xl bg-[var(--accent-sign)] px-5 text-sm font-bold text-white"
            >
              儲存修訂版本
            </button>
          </div>
        </form>
      </dialog>

      {/* Native <dialog>: Direct In-Place Skeleton Editor (record / replace / add / delete right inside Lexicon!) */}
      <dialog
        ref={skeletonModalRef}
        onCancel={(e) => {
          e.preventDefault();
          closeDirectSkeletonEditor();
        }}
        aria-labelledby="direct-skeleton-title"
      >
        {activeSkeletonEntry && (() => {
          const motions = activeSkeletonEntry.canonicalMotions ?? [];
          const activeIdx = Math.min(skeletonEditSlotIdx, Math.max(0, motions.length - 1));
          const activeSample = motions[activeIdx] ?? null;
          return (
            <div className="flex max-h-[90dvh] flex-col overflow-hidden p-3.5 sm:p-5">
              <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] pb-2.5 sm:pb-3">
                <div>
                  <h2 id="direct-skeleton-title" className="text-base font-bold text-[var(--ink-primary)] sm:text-lg">
                    修改詞庫骨架：「{activeSkeletonEntry.term}」
                  </h2>
                  <p className="hidden text-xs text-[var(--ink-secondary)] sm:block">
                    不用離開詞彙庫，直接拍攝覆蓋目前骨架或新增至多 3 組骨架（不存影音檔）。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeDirectSkeletonEditor}
                  aria-label="關閉骨架編輯視窗"
                  className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-[var(--bg-muted)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Mobile Fixed Split inside Modal: Top pinned Camera + Capture Bar ALWAYS on same screen! */}
              <div className="mt-2.5 flex min-h-0 flex-1 flex-col gap-3 sm:mt-3 sm:grid sm:grid-cols-2 sm:gap-4">
                {/* Left / Mobile Top Pinned: Live Webcam Capture */}
                <div className="shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#101e1b]">
                  <div className="relative h-[26dvh] min-h-[155px] max-h-[220px] w-full sm:aspect-[4/3] sm:h-auto sm:max-h-none">
                    <video
                      ref={modalVideoRef}
                      playsInline
                      muted
                      className="h-full w-full -scale-x-100 object-cover"
                    />
                    <canvas
                      ref={modalCanvasRef}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 h-full w-full -scale-x-100 object-cover"
                    />
                    {(modalCountdown > 0 || modalCapturing) && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/50 text-white">
                        <span className="text-xs font-semibold">擷取純字符骨架中…</span>
                        <span className="tabular-nums mt-1 text-4xl font-bold text-[#ffd18c]">
                          {modalCountdown > 0 ? modalCountdown : '比出手勢'}
                        </span>
                      </div>
                    )}
                    {!modalCameraReady && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-xs text-white/85">
                        {modalCameraLoading ? (
                          <Loader2 className="h-6 w-6 animate-spin text-[#88e2d3]" aria-hidden="true" />
                        ) : (
                          <button
                            type="button"
                            onClick={() => void startModalCamera()}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--accent-sign)] px-3.5 text-xs font-bold text-white"
                          >
                            <Camera className="h-4 w-4" aria-hidden="true" />
                            開啟鏡頭
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Right / Mobile Bottom Scrollable: Primary Capture Actions FIRST, then Current Skeleton Preview */}
                <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain">
                  <p className="rounded-lg bg-[var(--bg-muted)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)]">
                    {modalStatusText}
                  </p>

                  {/* Primary Capture Buttons right below camera on mobile so you see camera + tap capture together! */}
                  <div className="flex flex-wrap items-center gap-2">
                    {motions.length > 0 && (
                      <button
                        type="button"
                        disabled={modalCapturing || modalCountdown > 0 || modalCameraLoading}
                        onClick={() => void captureAndSaveDirectSkeleton('replace')}
                        className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent-sign)] px-3 text-xs font-bold text-white hover:bg-[var(--accent-sign-hover)] disabled:opacity-50"
                      >
                        <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
                        重拍覆蓋 #{activeIdx + 1}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={
                        motions.length >= 3 ||
                        modalCapturing ||
                        modalCountdown > 0 ||
                        modalCameraLoading
                      }
                      onClick={() => void captureAndSaveDirectSkeleton('append')}
                      className={`inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold disabled:opacity-45 ${
                        motions.length === 0
                          ? 'bg-[var(--accent-sign)] text-white hover:bg-[var(--accent-sign-hover)]'
                          : 'border border-[var(--accent-sign)] bg-[var(--accent-sign-soft)] text-[var(--accent-sign)] hover:bg-[var(--accent-sign)] hover:text-white'
                      }`}
                    >
                      <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
                      {motions.length >= 3
                        ? '已達 3 組上限'
                        : motions.length === 0
                          ? `拍攝「${activeSkeletonEntry.term}」`
                          : `新增第 ${motions.length + 1} 組`}
                    </button>
                  </div>

                  {/* Current 1..3 Skeletons Preview & Switcher */}
                  <div className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-[var(--ink-primary)]">
                        目前骨架（{motions.length} / 3）
                      </span>
                      <div className="flex gap-1">
                        {motions.map((m, idx) => (
                          <button
                            key={m.id || idx}
                            type="button"
                            onClick={() => setSkeletonEditSlotIdx(idx)}
                            className={`tabular-nums rounded px-2 py-0.5 text-[11px] font-bold ${
                              idx === activeIdx
                                ? 'bg-[var(--accent-sign)] text-white'
                                : 'border border-[var(--border-subtle)] bg-white text-[var(--ink-secondary)]'
                            }`}
                          >
                            #{idx + 1}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="mt-2 flex justify-center">
                      <SkeletonPreview
                        motion={activeSample}
                        width={200}
                        height={136}
                        label={`${activeSkeletonEntry.term} 骨架 #${activeIdx + 1} 預覽`}
                      />
                    </div>

                    {activeSample && (
                      <button
                        type="button"
                        disabled={modalCapturing || modalCountdown > 0}
                        onClick={() => void removeEntrySkeleton(activeSkeletonEntry, activeIdx)}
                        className="mt-2 inline-flex min-h-[34px] w-full items-center justify-center gap-1 rounded-lg border border-[var(--accent-reject)]/40 bg-white text-xs font-semibold text-[var(--accent-reject)] hover:bg-[var(--accent-reject-soft)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        刪除此組骨架 #{activeIdx + 1}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  {nextMissingInSameCategory && (
                    <button
                      type="button"
                      disabled={modalCapturing || modalCountdown > 0}
                      onClick={() => {
                        setSkeletonEditEntryId(nextMissingInSameCategory.id);
                        setSkeletonEditSlotIdx(0);
                        setModalStatusText(
                          `已切換至「${nextMissingInSameCategory.term}」，請直接按拍攝！`
                        );
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-white px-3 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]"
                    >
                      跳下一個待拍（{nextMissingInSameCategory.term}）
                    </button>
                  )}
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={autoAdvanceMissing}
                      onChange={(e) => setAutoAdvanceMissing(e.target.checked)}
                      className="h-4 w-4 accent-[var(--accent-sign)]"
                    />
                    拍完自動跳下一個
                  </label>
                </div>

                <button
                  type="button"
                  onClick={closeDirectSkeletonEditor}
                  className="min-h-[38px] rounded-xl border border-[var(--border-subtle)] px-4 text-xs font-semibold"
                >
                  完成關閉
                </button>
              </div>
            </div>
          );
        })()}
      </dialog>

      {/* Native <dialog>: Curator Admin Role Unlock */}
      <dialog ref={roleDialogRef} aria-labelledby="role-dialog-title">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void switchRole('curator', curatorPasscode);
          }}
          className="p-5"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
            <h2 id="role-dialog-title" className="text-lg font-bold text-[var(--ink-primary)]">
              啟用「詞庫管理員（Curator）」權限
            </h2>
            <button
              type="button"
              onClick={() => roleDialogRef.current?.close()}
              aria-label="關閉視窗"
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-[var(--bg-muted)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <p className="mt-3 text-xs text-[var(--ink-secondary)]">
            一般訪客無法直接刪除公共詞彙庫詞條以防惡意破壞；啟用管理員角色後，將開放「刪除詞條」按鈕與高信譽更名權限，且所有操作均自動寫入審計日誌。
          </p>
          {roleError && (
            <div
              role="alert"
              className="mt-3 rounded-xl bg-[var(--accent-reject-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-reject)]"
            >
              {roleError}
            </div>
          )}
          <div className="mt-3">
            <label htmlFor="curator-pass" className="block text-xs font-semibold">
              管理員通行碼（本機預設：<code>TSL-ADMIN-2026</code>，可於 <code>.env.local</code> 的 <code>CURATOR_PASSCODE</code> 自訂）
            </label>
            <input
              id="curator-pass"
              type="text"
              required
              value={curatorPasscode}
              onChange={(e) => setCuratorPasscode(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--border-strong)] px-3 py-2.5 text-sm font-mono"
            />
          </div>
          <div className="mt-4 flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              onClick={() => roleDialogRef.current?.close()}
              className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] px-4 text-sm font-semibold"
            >
              取消
            </button>
            <button
              type="submit"
              className="min-h-[40px] rounded-xl bg-[var(--accent-nmm)] px-5 text-sm font-bold text-white"
            >
              啟用管理員角色
            </button>
          </div>
        </form>
      </dialog>

      {/* Native <dialog>: JSON Inspector */}
      <dialog ref={jsonDialogRef} aria-labelledby="lex-json-title">
        <div className="p-5">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
            <h2 id="lex-json-title" className="text-base font-bold">
              {jsonModalTitle}
            </h2>
            <button
              type="button"
              onClick={() => jsonDialogRef.current?.close()}
              aria-label="關閉 JSON 檢視"
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-[var(--bg-muted)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <pre className="mt-3 max-h-[55vh] overflow-auto rounded-xl bg-[#142622] p-3.5 text-xs text-[#d6f5ee]">
            {jsonModalContent}
          </pre>
        </div>
      </dialog>
    </section>
  );
}

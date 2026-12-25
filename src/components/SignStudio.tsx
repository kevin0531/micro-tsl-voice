'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Check,
  Code2,
  Edit3,
  Expand,
  FlipHorizontal2,
  Hand,
  Loader2,
  PanelTop,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  composeSignSentence,
  detectDeviceAiCapabilities,
  type DeviceAiCapabilities,
} from '@/lib/ai/client-composer';
import {
  buildMotionSample,
  computeFrameMotionEnergy,
  normalizeRawFrame,
  summarizeNmm,
} from '@/lib/sign/features';
import { matchHeldPose, matchSignSequence, type CandidateTemplate } from '@/lib/sign/matcher';
import { HAND_CONNECTIONS, TslMediaPipeTracker } from '@/lib/sign/mediapipe-tracker';
import { classifyStaticGestureByMode } from '@/lib/sign/static-classifier';
import { assembleGlossQueue, resolveSymbolRun } from '@/lib/sign/word-assembler';
import { isSpeechSupported, speakText, stopSpeaking } from '@/lib/speech/tts';
import { SkeletonPreview } from './SkeletonPreview';
import type {
  ComposeResponse,
  ContributorProfile,
  GlossToken,
  LexiconEntry,
  LiveRecognitionMode,
  MotionSample,
  NmmFrame,
  NmmSummary,
  NmmToneTag,
  NormalizedSignFrame,
  OutputLanguage,
  PersonalSlot,
  SignRegion,
  SignStyle,
} from '@/types/sign';

interface SignStudioProps {
  contributor: ContributorProfile | null;
  slots: PersonalSlot[];
  lexiconEntries: LexiconEntry[];
  pendingRecaptureEntry: LexiconEntry | null;
  onClearPendingRecapture: () => void;
  onRefreshAll: () => Promise<void>;
  onEntriesUpdated: (entries: LexiconEntry[]) => void;
  onSlotsUpdated: (slots: PersonalSlot[]) => void;
  onAnnounce: (msg: string) => void;
  onAlert: (msg: string) => void;
}

const DEFAULT_NMM: NmmSummary = {
  browRaise: 0.1,
  browFurrow: 0.05,
  smile: 0.25,
  mouthOpen: 0.1,
  headNod: 0.1,
  headShake: 0.05,
  toneTag: 'neutral',
};

const TONE_LABELS: Record<NmmToneTag, string> = {
  neutral: '中性平述',
  question_yn: '挑眉・疑問',
  question_wh: '皺眉・詢問',
  negation: '搖頭・否定',
  friendly: '微笑・友善',
  emphasis: '強調語氣',
};

const TONE_CYCLE: NmmToneTag[] = [
  'neutral',
  'question_yn',
  'question_wh',
  'negation',
  'friendly',
];

export function SignStudio({
  contributor,
  slots,
  lexiconEntries,
  pendingRecaptureEntry,
  onClearPendingRecapture,
  onRefreshAll,
  onEntriesUpdated,
  onSlotsUpdated,
  onAnnounce,
  onAlert,
}: SignStudioProps) {
  // Camera & MediaPipe state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const trackerRef = useRef<TslMediaPipeTracker | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [mirrored, setMirrored] = useState(true);
  const [activeModels, setActiveModels] = useState<string[]>([]);
  const [recognitionMode, setRecognitionMode] = useState<LiveRecognitionMode>('tsl_words');
  const [autoLiveCompose, setAutoLiveCompose] = useState(true);
  const [autoSpeakOnCompose, setAutoSpeakOnCompose] = useState(false);

  // Live feedback signals
  const [liveNmm, setLiveNmm] = useState<NmmFrame>({
    browRaise: 0,
    browFurrow: 0,
    smile: 0,
    mouthOpen: 0,
    headYaw: 0,
    headPitch: 0,
  });
  const [liveCaptionHint, setLiveCaptionHint] = useState<string>(
    '按下「開始比手語轉文字」開啟鏡頭，或直接點選下方詞彙體驗即時組句與說話。'
  );
  const [spellBuffer, setSpellBuffer] = useState<string>('');
  const [handsVisible, setHandsVisible] = useState(false);
  const [liveDetectBadge, setLiveDetectBadge] = useState<string>('');
  const [slotFormError, setSlotFormError] = useState<string>('');
  const spellAutoCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Recording state for 5-slot enrollment
  const [recordingSlotIndex, setRecordingSlotIndex] = useState<number | null>(null);
  const [recordingLabel, setRecordingLabel] = useState<string>('');
  const [recordCountdown, setRecordCountdown] = useState<number>(0);
  const [isCapturingFrames, setIsCapturingFrames] = useState(false);
  const recordBufferRef = useRef<NormalizedSignFrame[]>([]);
  const recordStartTimeRef = useRef<number>(0);

  // Sliding-window dynamic segmentation refs
  const activeMotionBufferRef = useRef<NormalizedSignFrame[]>([]);
  const prevNormFrameRef = useRef<NormalizedSignFrame | null>(null);
  const lastActiveMotionTimeRef = useRef<number>(0);
  const lastTokenTimeRef = useRef<number>(0);
  const lastStaticMatchRef = useRef<{ token: string; sinceMs: number; committed: boolean }>({
    token: '',
    sinceMs: 0,
    committed: false,
  });
  const autoComposeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Queue & Sentence Compose state
  const [glossQueue, setGlossQueue] = useState<GlossToken[]>([]);
  const [outputLanguage, setOutputLanguage] = useState<OutputLanguage>('zh-TW');
  const [preferOfflineRule, setPreferOfflineRule] = useState(false);
  const [composing, setComposing] = useState(false);
  const [composeResult, setComposeResult] = useState<ComposeResponse | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [speechRate, setSpeechRate] = useState<number>(1.0);
  const [deviceAi, setDeviceAi] = useState<DeviceAiCapabilities | null>(null);

  // Native <dialog> refs for editing slot, inspecting JSON params, and fullscreen card
  const editDialogRef = useRef<HTMLDialogElement | null>(null);
  const jsonDialogRef = useRef<HTMLDialogElement | null>(null);
  const fullscreenDialogRef = useRef<HTMLDialogElement | null>(null);
  const skeletonInspectDialogRef = useRef<HTMLDialogElement | null>(null);

  const [selectedSlotSkeleton, setSelectedSlotSkeleton] = useState<Record<number, number>>({});
  const [inspectingSkeleton, setInspectingSkeleton] = useState<{
    title: string;
    samples: MotionSample[];
    activeIdx: number;
    slotIndex?: number;
  } | null>(null);

  const [editingSlotIndex, setEditingSlotIndex] = useState<number>(1);
  const [editTerms, setEditTerms] = useState<string[]>(['']);
  const [editMeaning, setEditMeaning] = useState('');
  const [editStyle, setEditStyle] = useState<SignStyle>('tsl_natural');
  const [editRegion, setEditRegion] = useState<SignRegion>('general');
  const [editNmmHint, setEditNmmHint] = useState('');
  const [editSamples, setEditSamples] = useState<MotionSample[]>([]);
  const [savingSlot, setSavingSlot] = useState(false);
  const [publishingSlotIndex, setPublishingSlotIndex] = useState<number | null>(null);
  const [publishingAll, setPublishingAll] = useState(false);
  const [publishAllProgress, setPublishAllProgress] = useState<string>('');
  const [missingFilter, setMissingFilter] = useState<'all' | 'tsl' | 'digits' | 'english'>('all');
  const [autoNextMissing, setAutoNextMissing] = useState(true);
  const [batchMissingRunning, setBatchMissingRunning] = useState(false);
  const [showContributeDrawer, setShowContributeDrawer] = useState(false);
  const [mobileSplitLocked, setMobileSplitLocked] = useState(false);
  const [enableTripleClear, setEnableTripleClear] = useState(true);
  const [tripleClearProgress, setTripleClearProgress] = useState<{ term: string; count: number } | null>(null);
  const enableTripleClearRef = useRef(enableTripleClear);
  enableTripleClearRef.current = enableTripleClear;
  const tripleClearTrackerRef = useRef<{ key: string; term: string; count: number; lastMs: number }>({
    key: '',
    term: '',
    count: 0,
    lastMs: 0,
  });
  const tripleClearResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const batchStopRequestedRef = useRef<boolean>(false);

  const [inspectJsonTitle, setInspectJsonTitle] = useState('');
  const [inspectJsonText, setInspectJsonText] = useState('');

  useEffect(() => {
    setDeviceAi(detectDeviceAiCapabilities());
  }, []);

  // Build candidate templates (personal 5 slots get priority boost + verified/staging lexicon entries sorted by top votes)
  const candidates = useMemo<CandidateTemplate[]>(() => {
    const list: CandidateTemplate[] = [];

    for (const s of slots) {
      if (s.samples.length === 0) continue;
      const linked = s.linkedLexiconId
        ? lexiconEntries.find((e) => e.id === s.linkedLexiconId)
        : lexiconEntries.find((e) => e.term === s.term);
      const personalTerms = (s.terms && s.terms.length > 0 ? s.terms : [s.term]).slice(0, 5);
      const topSynonyms = linked
        ? [
            { term: linked.term, netScore: linked.netScore },
            ...linked.synonyms.map((syn) => ({
              synonymId: syn.id,
              term: syn.synonymTerm,
              netScore: syn.netScore,
            })),
            ...personalTerms
              .filter(
                (pt) =>
                  pt !== linked.term &&
                  !linked.synonyms.some((syn) => syn.synonymTerm === pt)
              )
              .map((pt, i) => ({ term: pt, netScore: Number((0.5 - i * 0.05).toFixed(1)) })),
          ].sort((a, b) => b.netScore - a.netScore)
        : personalTerms.map((pt, i) => ({
            term: pt,
            netScore: Number((5 - i).toFixed(1)),
          }));

      list.push({
        id: `slot-${s.slotIndex}`,
        term: linked ? linked.topDisplayTerm : personalTerms[0],
        source: 'slot',
        slotIndex: s.slotIndex,
        lexiconEntryId: linked?.id ?? null,
        specialAction: linked?.specialAction ?? null,
        samples: s.samples,
        topSynonyms,
        priorityBoost: 0.04,
      });
    }

    for (const entry of lexiconEntries) {
      const motions = entry.canonicalMotions?.length
        ? entry.canonicalMotions
        : entry.canonicalMotion
          ? [entry.canonicalMotion]
          : [];
      if (motions.length === 0) continue;
      const topSynonyms = [
        { term: entry.term, netScore: entry.netScore },
        ...entry.synonyms.map((syn) => ({
          synonymId: syn.id,
          term: syn.synonymTerm,
          netScore: syn.netScore,
        })),
      ].sort((a, b) => b.netScore - a.netScore);

      list.push({
        id: `lex-${entry.id}`,
        term: entry.topDisplayTerm, // Always top-voted phrasing first!
        source: 'lexicon',
        lexiconEntryId: entry.id,
        specialAction: entry.specialAction ?? null,
        samples: motions, // All 1..3 skeleton variations participate in live recognition!
        topSynonyms,
      });
    }

    return list;
  }, [slots, lexiconEntries]);

  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;
  const recognitionModeRef = useRef(recognitionMode);
  recognitionModeRef.current = recognitionMode;
  const autoLiveComposeRef = useRef(autoLiveCompose);
  autoLiveComposeRef.current = autoLiveCompose;
  const isCapturingRef = useRef(isCapturingFrames);
  isCapturingRef.current = isCapturingFrames;
  const isRecordingBusyRef = useRef(false);
  isRecordingBusyRef.current =
    isCapturingFrames ||
    recordCountdown > 0 ||
    recordingSlotIndex !== null ||
    batchMissingRunning;

  // Auto-expand contribute drawer if user has pending drafts
  useEffect(() => {
    if (slots.length > 0) setShowContributeDrawer(true);
  }, [slots.length]);

  // Prevent background body scrolling while mobile 40/60 split-screen lock is active
  useEffect(() => {
    if (!mobileSplitLocked) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileSplitLocked(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileSplitLocked]);

  const handleCompose = useCallback(
    async (overrideQueue?: GlossToken[]) => {
      const targetQueue = overrideQueue ?? glossQueue;
      if (targetQueue.length === 0) {
        onAlert('請先比出或點選至少 1 個手語詞彙，再進行 AI 組句。');
        return;
      }

      setComposing(true);
      try {
        const res = await composeSignSentence(
          {
            glosses: targetQueue.map((g) => ({
              term: g.term,
              style: g.style,
              confidence: g.confidence,
              nmm: g.nmm,
              topSynonyms: g.topSynonyms.slice(0, 3).map((s) => ({
                term: s.term,
                netScore: s.netScore,
              })),
            })),
            outputLanguage,
            dialect: 'tsl_natural',
          },
          preferOfflineRule
        );
        setComposeResult(res);
        onAnnounce(`已組句：${res.sentence}`);
        if (autoSpeakOnCompose) {
          speakText(res.sentence, {
            rate: speechRate,
            language: outputLanguage,
            onStart: () => setSpeaking(true),
            onEnd: () => setSpeaking(false),
            onError: onAlert,
          });
        }
      } finally {
        setComposing(false);
      }
    },
    [glossQueue, outputLanguage, preferOfflineRule, autoSpeakOnCompose, speechRate, onAnnounce, onAlert]
  );

  const handleComposeRef = useRef(handleCompose);
  handleComposeRef.current = handleCompose;

  const clearTranslationScreen = useCallback(
    (customHint?: string) => {
      if (autoComposeTimerRef.current) clearTimeout(autoComposeTimerRef.current);
      if (spellAutoCommitTimerRef.current) clearTimeout(spellAutoCommitTimerRef.current);
      if (tripleClearResetTimerRef.current) clearTimeout(tripleClearResetTimerRef.current);
      stopSpeaking();
      setSpeaking(false);
      setGlossQueue([]);
      setComposeResult(null);
      setSpellBuffer('');
      tripleClearTrackerRef.current = { key: '', term: '', count: 0, lastMs: 0 };
      setTripleClearProgress(null);
      const msg = customHint ?? '已清除翻譯句子與已比詞彙，隨時可開始下一句對話。';
      setLiveCaptionHint(msg);
      onAnnounce(msg);
    },
    [onAnnounce]
  );

  const pushGlossToken = useCallback(
    (token: GlossToken) => {
      // Check special action: repeating a `clear_screen_3x` sign (e.g. 「清除」) 3 times clears sentence & speech screen!
      const isClearTrigger =
        enableTripleClearRef.current && token.specialAction === 'clear_screen_3x';
      let isWaitingForMoreClearReps = false;

      if (isClearTrigger) {
        const nowMs = Date.now();
        const key = token.lexiconEntryId ? `lex-${token.lexiconEntryId}` : token.term;
        const prevTrack = tripleClearTrackerRef.current;
        const nextCount =
          prevTrack.key === key && nowMs - prevTrack.lastMs <= 6500 ? prevTrack.count + 1 : 1;
        tripleClearTrackerRef.current = { key, term: token.term, count: nextCount, lastMs: nowMs };

        if (tripleClearResetTimerRef.current) clearTimeout(tripleClearResetTimerRef.current);

        if (nextCount >= 3) {
          clearTranslationScreen(
            `已重複比 3 次「${token.term}」，翻譯句子與發聲畫面已清除！`
          );
          return;
        }

        isWaitingForMoreClearReps = true;
        setTripleClearProgress({ term: token.term, count: nextCount });
        tripleClearResetTimerRef.current = setTimeout(() => {
          tripleClearTrackerRef.current = { key: '', term: '', count: 0, lastMs: 0 };
          setTripleClearProgress(null);
        }, 6500);
      } else {
        tripleClearTrackerRef.current = { key: '', term: '', count: 0, lastMs: 0 };
        setTripleClearProgress(null);
      }

      setGlossQueue((prev) => {
        // Automatically assemble consecutive single letters/digits & look-alikes (e.g. L + 0 + 2 + E -> love)
        const next = assembleGlossQueue([...prev, token]).slice(-8);
        const latestTerm = next[next.length - 1]?.term ?? token.term;
        const wasAssembled = latestTerm.toLowerCase() !== token.term.toLowerCase();
        if (isWaitingForMoreClearReps) {
          const curCount = tripleClearTrackerRef.current.count;
          setLiveCaptionHint(
            `清除手勢 ${curCount} / 3：再重複比 ${3 - curCount} 次「${token.term}」即清除翻譯句子與發聲畫面`
          );
        } else {
          setLiveCaptionHint(
            wasAssembled
              ? `自動組字：${latestTerm}（已併合相似手形為單一詞彙）`
              : `即時辨識：${latestTerm}（${TONE_LABELS[token.nmm.toneTag]}）`
          );
        }
        if (autoLiveComposeRef.current) {
          if (autoComposeTimerRef.current) clearTimeout(autoComposeTimerRef.current);
          autoComposeTimerRef.current = setTimeout(
            () => {
              void handleComposeRef.current(next);
            },
            isWaitingForMoreClearReps ? 2600 : 1400
          );
        }
        return next;
      });
      onAnnounce(`辨識到詞彙 ${token.term}`);
    },
    [clearTranslationScreen, onAnnounce]
  );

  const pushGlossRef = useRef(pushGlossToken);
  pushGlossRef.current = pushGlossToken;

  const stopCamera = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setHandsVisible(false);
    setLiveCaptionHint('鏡頭已關閉。隨時可再按「開始比手語轉文字」。');
  }, []);

  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      if (autoComposeTimerRef.current) clearTimeout(autoComposeTimerRef.current);
      if (spellAutoCommitTimerRef.current) clearTimeout(spellAutoCommitTimerRef.current);
      if (tripleClearResetTimerRef.current) clearTimeout(tripleClearResetTimerRef.current);
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
      }
      trackerRef.current?.close();
    };
  }, []);

  const drawOverlay = useCallback(
    (
      hands: Array<Array<{ x: number; y: number }>>,
      shoulders: { left: { x: number; y: number } | null; right: { x: number; y: number } | null },
      faceDetected: boolean
    ) => {
      const canvas = overlayCanvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video) return;
      const w = video.videoWidth || 640;
      const h = video.videoHeight || 480;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);

      // Shoulders alignment reference line
      if (shoulders.left && shoulders.right) {
        ctx.strokeStyle = 'rgba(184, 98, 0, 0.55)';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(shoulders.left.x * w, shoulders.left.y * h);
        ctx.lineTo(shoulders.right.x * w, shoulders.right.y * h);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Face detected subtle corner badge
      if (faceDetected) {
        ctx.fillStyle = 'rgba(184, 98, 0, 0.85)';
        ctx.beginPath();
        ctx.arc(w - 22, 22, 6, 0, Math.PI * 2);
        ctx.fill();
      }

      // Draw teal hand skeletons
      for (const hand of hands) {
        ctx.strokeStyle = '#0f6b5e';
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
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
        ctx.strokeStyle = '#0f6b5e';
        ctx.lineWidth = 2;
        for (let i = 0; i < hand.length; i += 1) {
          ctx.beginPath();
          ctx.arc(hand[i].x * w, hand[i].y * h, i % 4 === 0 ? 4.5 : 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    },
    []
  );

  const startCamera = useCallback(
    async (nextFacing: 'user' | 'environment' = facingMode) => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        onAlert('此瀏覽器或非 HTTPS 環境無法存取攝影機，你仍可直接點選詞彙與詞庫體驗完整流程。');
        return;
      }

      setCameraLoading(true);
      setLiveCaptionHint('正在載入瀏覽器端 MediaPipe 手部＋臉部＋肩膀模型（0 token）…');

      try {
        stopCamera();
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: nextFacing,
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 24, max: 30 },
          },
          audio: false,
        });
        streamRef.current = stream;

        if (!trackerRef.current) {
          trackerRef.current = new TslMediaPipeTracker();
        }
        const loadedModels = await trackerRef.current.init();
        setActiveModels(loadedModels);

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
        }

        setCameraActive(true);
        setLiveCaptionHint('鏡頭已就緒！請讓臉部與雙手出現在引導框內開始比手語。');

        let lastProcessMs = 0;
        const isMobile = /iPhone|iPad|Android/i.test(navigator.userAgent);
        const minIntervalMs = isMobile ? 72 : 45; // ~14 fps mobile, ~22 fps desktop

        const loop = (nowMs: number) => {
          rafRef.current = requestAnimationFrame(loop);
          if (nowMs - lastProcessMs < minIntervalMs) return;
          lastProcessMs = nowMs;

          const v = videoRef.current;
          const tracker = trackerRef.current;
          if (!v || !tracker || v.readyState < 2) return;

          const out = tracker.detectForVideo(v, nowMs);
          if (!out) return;

          drawOverlay(out.handsForDraw, out.shouldersForDraw, out.faceDetected);
          setLiveNmm(out.raw.nmm);
          const hasAnyHand = Boolean(out.raw.leftHand || out.raw.rightHand);
          setHandsVisible(hasAnyHand);

          const normFrame = normalizeRawFrame(out.raw, 0);

          // Mode A: Capturing frames for enrollment (only pure numbers, never video)
          if (isCapturingRef.current) {
            recordBufferRef.current.push(normFrame);
            return;
          }

          // Pause ALL live detection & auto-compose during countdown, saving, or batch capture gaps
          if (isRecordingBusyRef.current) {
            activeMotionBufferRef.current = [];
            lastStaticMatchRef.current = { token: '', sinceMs: 0, committed: false };
            setLiveDetectBadge('');
            prevNormFrameRef.current = normFrame;
            return;
          }

          // Mode B: Live Recognition
          const mode = recognitionModeRef.current;
          const dominantHand = out.raw.rightHand ?? out.raw.leftHand;
          const shoulderY =
            out.raw.leftShoulder && out.raw.rightShoulder
              ? (out.raw.leftShoulder.y + out.raw.rightShoulder.y) / 2
              : 0.58;

          // B1. Digits (0-10) or English (A-Z) mode — DIRECTLY linked to Lexicon DB skeletons first!
          if (mode === 'digits' || mode === 'english') {
            const customModeCandidates = candidatesRef.current.filter((c) =>
              mode === 'digits' ? /^\d+$/.test(c.term) : /^[A-Za-z]$/.test(c.term)
            );
            const recordedTermsSet = new Set(customModeCandidates.map((c) => c.term));
            // Generous handshape-focused match directly against Lexicon DB + personal skeletons
            const customHeld = matchHeldPose(normFrame, customModeCandidates, 0.56);

            // Only use hardcoded geometric fallback if NO lexicon skeleton matched AND that fallback token has NO lexicon skeleton yet
            const rawFallback = !customHeld
              ? classifyStaticGestureByMode(mode, dominantHand, shoulderY)
              : null;
            const fallbackStatic =
              rawFallback && !recordedTermsSet.has(rawFallback.token) ? rawFallback : null;

            const activeToken = customHeld?.candidate.term ?? fallbackStatic?.token ?? '';
            const activeLabel = customHeld
              ? `詞庫骨架：${customHeld.candidate.term}`
              : fallbackStatic?.label ?? '';
            const activeConf = customHeld?.confidence ?? fallbackStatic?.confidence ?? 0;
            const activeHint = customHeld
              ? `直接比對台灣手語詞庫「${customHeld.candidate.term}」骨架參數`
              : fallbackStatic?.hint ?? '';

            if (activeToken) {
              setLiveDetectBadge(`${activeLabel} ${Math.round(activeConf * 100)}%`);
              if (lastStaticMatchRef.current.token === activeToken) {
                const heldMs = nowMs - lastStaticMatchRef.current.sinceMs;
                setLiveCaptionHint(`穩定偵測中：${activeLabel}（${activeHint}）`);
                if (heldMs >= 480 && !lastStaticMatchRef.current.committed) {
                  lastStaticMatchRef.current.committed = true;
                  setSpellBuffer((prev) => {
                    const nextVal = `${prev}${activeToken}`.slice(0, 18);
                    if (autoLiveComposeRef.current) {
                      if (spellAutoCommitTimerRef.current) {
                        clearTimeout(spellAutoCommitTimerRef.current);
                      }
                      spellAutoCommitTimerRef.current = setTimeout(() => {
                        const resolved = resolveSymbolRun(nextVal.split(''));
                        pushGlossRef.current({
                          id: `tok-${Date.now()}-spell`,
                          term: resolved.assembled,
                          source: resolved.kind,
                          confidence: activeConf,
                          nmm: DEFAULT_NMM,
                          topSynonyms:
                            resolved.assembled.toLowerCase() !== nextVal.toLowerCase()
                              ? [
                                  { term: resolved.assembled, netScore: 5 },
                                  { term: nextVal, netScore: 2 },
                                ]
                              : [],
                        });
                        setSpellBuffer('');
                      }, 1250);
                    }
                    return nextVal;
                  });
                  onAnnounce(`已辨識 ${activeToken}`);
                }
              } else {
                lastStaticMatchRef.current = { token: activeToken, sinceMs: nowMs, committed: false };
              }
            } else {
              setLiveDetectBadge('');
              lastStaticMatchRef.current = { token: '', sinceMs: nowMs, committed: false };
            }
            prevNormFrameRef.current = normFrame;
            return;
          }

          // B2. Taiwan Sign Language mode: dynamic DTW + held-pose matching (supports both moving and static signs like "5")
          const energy = computeFrameMotionEnergy(prevNormFrameRef.current, normFrame);
          prevNormFrameRef.current = normFrame;

          // Higher motion threshold (0.028) so natural hand tremor while holding a pose (like "5") is NOT mistaken for endless dynamic motion
          if (hasAnyHand && energy > 0.028) {
            // Reset static lock on intentional hand movement so repeating a sign 3x works smoothly without leaving frame
            if (lastStaticMatchRef.current.committed) {
              lastStaticMatchRef.current = { token: '', sinceMs: nowMs, committed: false };
            }
            activeMotionBufferRef.current.push(normFrame);
            if (activeMotionBufferRef.current.length > 48) {
              activeMotionBufferRef.current.shift();
            }
            lastActiveMotionTimeRef.current = nowMs;
            setLiveDetectBadge('動態動作追蹤中…');
            setLiveCaptionHint('偵測手語動態動作中（含臉部表情）…');
          } else if (
            activeMotionBufferRef.current.length >= 6 &&
            nowMs - lastActiveMotionTimeRef.current >= 520 &&
            nowMs - lastTokenTimeRef.current >= 850
          ) {
            const captured = activeMotionBufferRef.current;
            activeMotionBufferRef.current = [];
            const resampled = buildMotionSample(captured, captured.length * minIntervalMs);
            const match = matchSignSequence(resampled.frames, candidatesRef.current, 0.5);

            if (match) {
              lastTokenTimeRef.current = nowMs;
              setLiveDetectBadge(`命中：${match.candidate.term}（${Math.round(match.confidence * 100)}%）`);
              pushGlossRef.current({
                id: `tok-${Date.now()}`,
                term: match.candidate.term,
                source: match.candidate.source,
                confidence: match.confidence,
                lexiconEntryId: match.candidate.lexiconEntryId,
                slotIndex: match.candidate.slotIndex,
                specialAction: match.candidate.specialAction ?? null,
                nmm: resampled.nmmSummary,
                topSynonyms: match.candidate.topSynonyms ?? [],
              });
            }
          } else if (hasAnyHand && energy <= 0.028 && nowMs - lastTokenTimeRef.current >= 900) {
            // 1) First prioritize user's own recorded signs (personal slots) & lexicon static poses!
            const personalOnly = candidatesRef.current.filter((c) => c.source === 'slot');
            const heldMatch =
              matchHeldPose(normFrame, personalOnly, 0.5) ??
              matchHeldPose(normFrame, candidatesRef.current, 0.42);

            if (heldMatch) {
              const pct = Math.round(heldMatch.confidence * 100);
              setLiveDetectBadge(`比對到「${heldMatch.candidate.term}」${pct}%`);
              if (lastStaticMatchRef.current.token === heldMatch.candidate.id) {
                const heldMs = nowMs - lastStaticMatchRef.current.sinceMs;
                setLiveCaptionHint(
                  `偵測到自訂手語「${heldMatch.candidate.term}」（信心 ${pct}%），保持一下即自動確認…`
                );
                if (heldMs >= 480 && !lastStaticMatchRef.current.committed) {
                  lastStaticMatchRef.current.committed = true;
                  lastTokenTimeRef.current = nowMs;
                  pushGlossRef.current({
                    id: `tok-${Date.now()}`,
                    term: heldMatch.candidate.term,
                    source: heldMatch.candidate.source,
                    confidence: heldMatch.confidence,
                    lexiconEntryId: heldMatch.candidate.lexiconEntryId,
                    slotIndex: heldMatch.candidate.slotIndex,
                    specialAction: heldMatch.candidate.specialAction ?? null,
                    nmm: summarizeNmm([normFrame]),
                    topSynonyms: heldMatch.candidate.topSynonyms ?? [],
                  });
                }
              } else {
                lastStaticMatchRef.current = {
                  token: heldMatch.candidate.id,
                  sinceMs: nowMs,
                  committed: false,
                };
              }
            } else {
              // 2) Fallback: built-in starter TSL handshape (我 / 你 / 好 / OK / 等一下 / 愛你)
              const starter = classifyStaticGestureByMode('tsl_words', dominantHand, shoulderY);
              if (starter) {
                setLiveDetectBadge(`基礎手勢：${starter.token}`);
                if (lastStaticMatchRef.current.token === starter.token) {
                  if (
                    nowMs - lastStaticMatchRef.current.sinceMs >= 620 &&
                    !lastStaticMatchRef.current.committed
                  ) {
                    lastStaticMatchRef.current.committed = true;
                    lastTokenTimeRef.current = nowMs;
                    const nmmSum = summarizeNmm([normFrame]);
                    pushGlossRef.current({
                      id: `tok-${Date.now()}`,
                      term: starter.token,
                      source: 'starter',
                      confidence: starter.confidence,
                      nmm: nmmSum,
                      topSynonyms: [],
                    });
                  }
                } else {
                  lastStaticMatchRef.current = {
                    token: starter.token,
                    sinceMs: nowMs,
                    committed: false,
                  };
                }
              } else {
                setLiveDetectBadge('');
              }
            }
          } else if (!hasAnyHand) {
            setLiveDetectBadge('');
            lastStaticMatchRef.current = { token: '', sinceMs: 0, committed: false };
          }
        };

        rafRef.current = requestAnimationFrame(loop);
      } catch (err) {
        const msg =
          err instanceof Error
            ? `無法開啟攝影機或模型：${err.message}`
            : '無法開啟攝影機，請檢查瀏覽器相機權限。';
        onAlert(msg);
        setLiveCaptionHint('無法啟動攝影機；你可以點選下方詞彙與社群詞庫測試完整組句與說話流程。');
      } finally {
        setCameraLoading(false);
      }
    },
    [facingMode, stopCamera, drawOverlay, onAlert, onAnnounce]
  );

  const nextPersonalSignIndex = useMemo(() => {
    if (slots.length === 0) return 1;
    return Math.max(...slots.map((s) => s.slotIndex)) + 1;
  }, [slots]);

  // Open edit dialog for a personal sign (each sign defines 1..5 distinct words/terms)
  const openEditSlot = (slotIndex: number) => {
    const existing = slots.find((s) => s.slotIndex === slotIndex);
    setSlotFormError('');
    setEditingSlotIndex(slotIndex);
    setEditTerms(existing && existing.terms.length > 0 ? [...existing.terms] : ['']);
    setEditMeaning(existing?.meaning ?? '');
    setEditStyle(existing?.style ?? 'tsl_natural');
    setEditRegion(existing?.region ?? 'general');
    setEditNmmHint(existing?.nmmHint ?? '');
    setEditSamples(existing?.samples ?? []);
    editDialogRef.current?.showModal();
  };

  // One-click recalibration for any fixed digit (0-10), English letter (A-Z), or specific lexicon entry:
  // saves to personal calibration AND (when Curator) directly updates lexicon_entries canonicalMotion in SQLite!
  const calibrateSpecificTerm = useCallback(async (targetTerm: string, explicitLexiconId?: number) => {
    if (!cameraActive) {
      await startCamera();
    }
    const existing = slots.find((s) => s.term === targetTerm || s.terms.includes(targetTerm));
    const slotIndex = existing ? existing.slotIndex : nextPersonalSignIndex;
    const matchingLex = explicitLexiconId
      ? lexiconEntries.find((e) => e.id === explicitLexiconId)
      : lexiconEntries.find((e) => e.term === targetTerm);

    // Check 3-skeleton cap upfront before recording
    if (
      contributor?.role === 'curator' &&
      explicitLexiconId &&
      matchingLex &&
      (matchingLex.canonicalMotions?.length ?? 0) >= 3
    ) {
      onAlert(`「${targetTerm}」在詞庫中已有 3 個骨架上限，請先到詞庫刪除其中一個舊骨架再新增。`);
      return;
    }
    if (!explicitLexiconId && existing && existing.samples.length >= 3) {
      onAlert(`你的「${targetTerm}」已達 3 個骨架上限，請先點下方骨架旁的 × 刪除其中一個再新增。`);
      return;
    }

    if (autoComposeTimerRef.current) clearTimeout(autoComposeTimerRef.current);
    if (spellAutoCommitTimerRef.current) clearTimeout(spellAutoCommitTimerRef.current);
    setLiveDetectBadge('');
    setRecordingSlotIndex(slotIndex);
    setRecordingLabel(`「${targetTerm}」新增骨架（上限 3 個）`);
    setRecordCountdown(3);
    setLiveCaptionHint(`準備為「${targetTerm}」新增一組骨架參數，請在倒數結束時比出「${targetTerm}」…`);

    for (let c = 3; c >= 1; c -= 1) {
      setRecordCountdown(c);
      await new Promise((r) => setTimeout(r, 650));
    }

    setRecordCountdown(0);
    recordBufferRef.current = [];
    recordStartTimeRef.current = Date.now();
    setIsCapturingFrames(true);
    setLiveCaptionHint(`正在擷取「${targetTerm}」骨架參數（約 1.6 秒，保持比法即可）…`);

    await new Promise((r) => setTimeout(r, 1650));
    setIsCapturingFrames(false);
    setRecordingSlotIndex(null);
    setRecordingLabel('');

    const captured = recordBufferRef.current;
    const duration = Date.now() - recordStartTimeRef.current;

    if (captured.length < 4) {
      onAlert(`未偵測到「${targetTerm}」的手部骨架，請確認手部在鏡頭框內後再拍一次。`);
      return;
    }

    const newSample = buildMotionSample(captured, duration, `calib-${targetTerm}-${Date.now()}`);

    // 1. Append to personal signs (up to 3 skeletons)
    const nextPersonalSamples = existing
      ? [...existing.samples, newSample].slice(0, 3)
      : [newSample];
    const res = await fetch(`/api/slots/${slotIndex}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        terms: existing ? existing.terms : [targetTerm],
        meaning: existing?.meaning || `使用者拍攝之「${targetTerm}」比法`,
        style: 'tsl_natural',
        region: 'general',
        nmmHint: existing?.nmmHint || '自訂比法校準',
        samples: nextPersonalSamples,
        linkedLexiconId: matchingLex?.id ?? existing?.linkedLexiconId ?? null,
      }),
    });
    const data = (await res.json()) as { slots?: PersonalSlot[]; error?: string };
    if (!res.ok) {
      onAlert(data.error ?? `儲存「${targetTerm}」骨架參數失敗。`);
      return;
    }
    if (data.slots) onSlotsUpdated(data.slots);

    // 2. If Curator role is active and a matching lexicon entry exists (e.g. fixed 0-10 / A-Z / TSL),
    // APPEND to lexicon_entries canonicalMotions (up to 3 skeletons)!
    let updatedSharedCount: number | null = null;
    if (contributor?.role === 'curator' && matchingLex) {
      const lexRes = await fetch(`/api/lexicon/${matchingLex.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appendMotion: newSample,
          changeNote: `詞庫管理員為「${targetTerm}」新增第 ${(matchingLex.canonicalMotions?.length ?? 0) + 1} 組骨架參數`,
        }),
      });
      const lexData = (await lexRes.json()) as {
        entry?: LexiconEntry;
        entries?: LexiconEntry[];
        error?: string;
      };
      if (lexRes.ok && lexData.entries) {
        onEntriesUpdated(lexData.entries);
        updatedSharedCount = lexData.entry?.canonicalMotions?.length ?? null;
      } else if (!lexRes.ok && lexData.error) {
        onAlert(lexData.error);
      }
    }

    const msg =
      updatedSharedCount !== null
        ? `已完成！已為「${targetTerm}」新增骨架至公共資料庫（目前 ${updatedSharedCount} / 3 組骨架，皆會參與即時辨識）。`
        : `已完成！已為「${targetTerm}」新增個人骨架（目前 ${nextPersonalSamples.length} / 3 組骨架）。`;
    setLiveCaptionHint(msg);
    onAnnounce(msg);
  }, [
    cameraActive,
    startCamera,
    slots,
    nextPersonalSignIndex,
    lexiconEntries,
    contributor,
    onAlert,
    onSlotsUpdated,
    onEntriesUpdated,
    onAnnounce,
  ]);

  // If Curator clicked「重拍骨架覆蓋」from LexiconBoard, launch capture right away!
  useEffect(() => {
    if (!pendingRecaptureEntry) return;
    const entry = pendingRecaptureEntry;
    onClearPendingRecapture();
    if (entry.category === '數字（固定）') setRecognitionMode('digits');
    else if (entry.category === '英文（固定）') setRecognitionMode('english');
    else setRecognitionMode('tsl_words');
    void calibrateSpecificTerm(entry.term, entry.id);
  }, [pendingRecaptureEntry, onClearPendingRecapture, calibrateSpecificTerm]);

  // Record a 1.8s motion sample directly into a personal sign (pure landmark numbers only, zero video)
  const startRecordForSlot = async (slotIndex: number) => {
    if (!cameraActive) {
      await startCamera();
    }
    const existing = slots.find((s) => s.slotIndex === slotIndex);
    if (existing && existing.samples.length >= 3) {
      onAlert(`「${existing.term}」已達 3 個骨架上限，請先刪除其中一組舊骨架再新增。`);
      return;
    }
    if (autoComposeTimerRef.current) clearTimeout(autoComposeTimerRef.current);
    if (spellAutoCommitTimerRef.current) clearTimeout(spellAutoCommitTimerRef.current);
    setLiveDetectBadge('');
    setRecordingSlotIndex(slotIndex);
    setRecordingLabel(existing ? `手語 #${slotIndex}「${existing.term}」` : `自訂手語 #${slotIndex}`);
    setRecordCountdown(3);
    setLiveCaptionHint(`準備錄製自訂手語 #${slotIndex}（只擷取骨架與表情參數，不存影音檔）…`);

    for (let c = 3; c >= 1; c -= 1) {
      setRecordCountdown(c);
      await new Promise((r) => setTimeout(r, 650));
    }

    setRecordCountdown(0);
    recordBufferRef.current = [];
    recordStartTimeRef.current = Date.now();
    setIsCapturingFrames(true);
    setLiveCaptionHint(`正在擷取手語 #${slotIndex} 骨架參數（約 1.8 秒）…`);

    await new Promise((r) => setTimeout(r, 1850));
    setIsCapturingFrames(false);
    setRecordingSlotIndex(null);
    setRecordingLabel('');

    const captured = recordBufferRef.current;
    const duration = Date.now() - recordStartTimeRef.current;

    if (captured.length < 4) {
      onAlert('擷取到的有效影格數不足（請確認手部出現在鏡頭框內），請再錄一次。');
      setLiveCaptionHint('擷取未成功，請確認手部入鏡後再試。');
      return;
    }

    const newSample = buildMotionSample(captured, duration);

    if (existing) {
      const nextSamples = [...existing.samples, newSample].slice(0, 3);
      const res = await fetch(`/api/slots/${slotIndex}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          terms: existing.terms.length > 0 ? existing.terms : [existing.term],
          meaning: existing.meaning,
          style: existing.style,
          region: existing.region,
          nmmHint: existing.nmmHint,
          samples: nextSamples,
          linkedLexiconId: existing.linkedLexiconId,
        }),
      });
      const data = (await res.json()) as { slots?: PersonalSlot[]; error?: string };
      if (!res.ok) {
        onAlert(data.error ?? '儲存骨架參數失敗。');
        return;
      }
      if (data.slots) onSlotsUpdated(data.slots);
      setLiveCaptionHint(`手語 #${slotIndex}「${existing.term}」已新增第 ${nextSamples.length} 組純字符骨架樣本！`);
      onAnnounce(`已儲存 ${existing.term} 的手語骨架參數`);
    } else {
      // Open edit modal pre-filled with the captured motion sample so user defines 1..5 terms for this sign
      setSlotFormError('');
      setEditingSlotIndex(slotIndex);
      setEditTerms(['']);
      setEditMeaning('');
      setEditStyle('tsl_natural');
      setEditRegion('general');
      setEditNmmHint(TONE_LABELS[newSample.nmmSummary.toneTag]);
      setEditSamples([newSample]);
      editDialogRef.current?.showModal();
    }
  };

  const saveSlotDefinition = async (e: React.FormEvent) => {
    e.preventDefault();
    setSlotFormError('');
    const cleanedTerms = editTerms.map((t) => t.trim()).filter(Boolean).slice(0, 5);
    if (cleanedTerms.length === 0) {
      setSlotFormError('請至少為此手語動作輸入 1 個詞彙（最多 5 個）。');
      return;
    }
    setSavingSlot(true);
    try {
      const res = await fetch(`/api/slots/${editingSlotIndex}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          terms: cleanedTerms,
          meaning: editMeaning,
          style: editStyle,
          region: editRegion,
          nmmHint: editNmmHint,
          samples: editSamples,
        }),
      });
      const data = (await res.json()) as { slots?: PersonalSlot[]; error?: string };
      if (!res.ok) {
        const msg = data.error ?? '儲存自訂手語失敗。';
        setSlotFormError(msg);
        onAlert(msg);
        return;
      }
      if (data.slots) onSlotsUpdated(data.slots);
      editDialogRef.current?.close();
      onAnnounce(`已寫入資料庫：手語 #${editingSlotIndex}（${cleanedTerms.join('、')}，共 ${editSamples.length} 組骨架參數）`);
    } finally {
      setSavingSlot(false);
    }
  };

  const removeSlotSkeleton = async (slot: PersonalSlot, sampleIndex: number) => {
    const nextSamples = slot.samples.filter((_, idx) => idx !== sampleIndex);
    const res = await fetch(`/api/slots/${slot.slotIndex}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        terms: slot.terms.length > 0 ? slot.terms : [slot.term],
        meaning: slot.meaning,
        style: slot.style,
        region: slot.region,
        nmmHint: slot.nmmHint,
        samples: nextSamples,
        linkedLexiconId: slot.linkedLexiconId,
      }),
    });
    const data = (await res.json()) as { slots?: PersonalSlot[]; error?: string };
    if (res.ok && data.slots) {
      onSlotsUpdated(data.slots);
      onAnnounce(`已移除「${slot.term}」第 ${sampleIndex + 1} 組骨架參數（剩餘 ${nextSamples.length} / 3）。`);
    }
  };

  const deleteSlot = async (slotIndex: number) => {
    const res = await fetch(`/api/slots/${slotIndex}`, { method: 'DELETE' });
    const data = (await res.json()) as { slots?: PersonalSlot[]; error?: string };
    if (res.ok && data.slots) {
      onSlotsUpdated(data.slots);
      onAnnounce(`已刪除自訂手語 #${slotIndex}`);
    }
  };

  const publishSlotToCommunity = async (slot: PersonalSlot) => {
    if (publishingSlotIndex !== null) return;
    setPublishingSlotIndex(slot.slotIndex);
    try {
      const allTerms = slot.terms.length > 0 ? slot.terms : [slot.term];
      const res = await fetch('/api/lexicon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetEntryId: slot.linkedLexiconId ?? null,
          term: allTerms[0],
          meaning: slot.meaning || `提供之手語動作：「${allTerms.join(' / ')}」`,
          category: '社群分享',
          style: slot.style,
          region: slot.region,
          nmmNote: slot.nmmHint,
          canonicalMotions: slot.samples.slice(0, 3),
          initialSynonyms: allTerms.slice(1, 5),
        }),
      });
      const data = (await res.json()) as {
        entries?: LexiconEntry[];
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        onAlert(data.error ?? '發佈至社群詞庫失敗。');
        return;
      }
      if (data.entries) onEntriesUpdated(data.entries);

      // Auto-remove from「提供的手語動作」queue once successfully published/updated in lexicon!
      const delRes = await fetch(`/api/slots/${slot.slotIndex}`, { method: 'DELETE' });
      if (delRes.ok) {
        const delData = (await delRes.json()) as { slots?: PersonalSlot[] };
        if (delData.slots) onSlotsUpdated(delData.slots);
      } else {
        onSlotsUpdated(slots.filter((s) => s.slotIndex !== slot.slotIndex));
      }

      onAnnounce(
        data.message ?? `已發佈並更新詞庫「${allTerms.join(' / ')}」，該項目已自動移出待發佈清單。`
      );
    } finally {
      setPublishingSlotIndex(null);
    }
  };

  const publishAllSlots = async () => {
    if (publishingAll || publishingSlotIndex !== null || slots.length === 0) return;
    setPublishingAll(true);
    let successCount = 0;
    const failedTerms: string[] = [];
    let latestEntries: LexiconEntry[] | null = null;
    let latestSlots: PersonalSlot[] = [...slots];

    try {
      const snapshot = [...slots];
      for (let i = 0; i < snapshot.length; i += 1) {
        const slot = snapshot[i];
        setPublishAllProgress(`發佈中 ${i + 1} / ${snapshot.length}（${slot.term}）…`);
        const allTerms = slot.terms.length > 0 ? slot.terms : [slot.term];

        const res = await fetch('/api/lexicon', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetEntryId: slot.linkedLexiconId ?? null,
            term: allTerms[0],
            meaning: slot.meaning || `提供之手語動作：「${allTerms.join(' / ')}」`,
            category: '社群分享',
            style: slot.style,
            region: slot.region,
            nmmNote: slot.nmmHint,
            canonicalMotions: slot.samples.slice(0, 3),
            initialSynonyms: allTerms.slice(1, 5),
          }),
        });
        const data = (await res.json()) as {
          entries?: LexiconEntry[];
          error?: string;
        };

        if (res.ok) {
          successCount += 1;
          if (data.entries) latestEntries = data.entries;
          const delRes = await fetch(`/api/slots/${slot.slotIndex}`, { method: 'DELETE' });
          if (delRes.ok) {
            const delData = (await delRes.json()) as { slots?: PersonalSlot[] };
            if (delData.slots) latestSlots = delData.slots;
          } else {
            latestSlots = latestSlots.filter((s) => s.slotIndex !== slot.slotIndex);
          }
        } else {
          failedTerms.push(`${slot.term}（${data.error ?? '失敗'}）`);
        }
      }

      if (latestEntries) onEntriesUpdated(latestEntries);
      onSlotsUpdated(latestSlots);

      if (failedTerms.length === 0) {
        onAnnounce(`已全部發佈完成！共成功更新 ${successCount} 筆至台灣手語詞彙庫並清空待發佈清單。`);
      } else {
        onAlert(
          `已成功發佈 ${successCount} 筆；另有 ${failedTerms.length} 筆未送出：${failedTerms.slice(0, 3).join('、')}`
        );
      }
    } finally {
      setPublishingAll(false);
      setPublishAllProgress('');
    }
  };

  // Capture a skeleton specifically for a lexicon entry that currently lacks skeletons;
  // when autoNextMissing is enabled, automatically continues to the next un-captured missing entry!
  const recordMissingLexiconEntry = async (startEntry: LexiconEntry) => {
    if (autoComposeTimerRef.current) clearTimeout(autoComposeTimerRef.current);
    if (spellAutoCommitTimerRef.current) clearTimeout(spellAutoCommitTimerRef.current);
    setLiveDetectBadge('');
    batchStopRequestedRef.current = false;
    setBatchMissingRunning(true);

    try {
      if (!cameraActive) {
        await startCamera();
      }

      let currentSlots = [...slots];
      let currentEntry: LexiconEntry | undefined = startEntry;

      while (currentEntry && !batchStopRequestedRef.current) {
        const entry: LexiconEntry = currentEntry;
        const existing = currentSlots.find(
          (s) => s.linkedLexiconId === entry.id || s.term === entry.term
        );
        const nextIdx =
          currentSlots.length === 0
            ? 1
            : Math.max(...currentSlots.map((s) => s.slotIndex)) + 1;
        const slotIndex = existing ? existing.slotIndex : nextIdx;

        if (existing && existing.samples.length >= 3) {
          onAlert(`「${entry.term}」已在待發佈清單累積 3 / 3 組骨架，請按「全部發佈詞庫」更新至詞彙庫。`);
          break;
        }

        setRecordingSlotIndex(slotIndex);
        setRecordingLabel(`待補骨架「${entry.term}」`);
        setRecordCountdown(3);
        setLiveCaptionHint(`準備拍攝缺骨架詞彙「${entry.term}」，請在倒數結束時比出動作…`);

        for (let c = 3; c >= 1; c -= 1) {
          if (batchStopRequestedRef.current) break;
          setRecordCountdown(c);
          await new Promise((r) => setTimeout(r, 620));
        }

        if (batchStopRequestedRef.current) {
          setRecordCountdown(0);
          setRecordingSlotIndex(null);
          setRecordingLabel('');
          setLiveCaptionHint('已停止連續拍攝缺骨架清單。');
          break;
        }

        setRecordCountdown(0);
        recordBufferRef.current = [];
        recordStartTimeRef.current = Date.now();
        setIsCapturingFrames(true);
        setLiveCaptionHint(`正在擷取「${entry.term}」純字符骨架參數（約 1.6 秒）…`);

        await new Promise((r) => setTimeout(r, 1650));
        setIsCapturingFrames(false);
        setRecordingSlotIndex(null);
        setRecordingLabel('');

        const captured = recordBufferRef.current;
        const duration = Date.now() - recordStartTimeRef.current;
        if (captured.length < 4) {
          onAlert(`未偵測到「${entry.term}」的手部骨架，已暫停連續拍攝；請確認手部入鏡後再點一次。`);
          break;
        }

        const newSample = buildMotionSample(captured, duration, `provide-${entry.id}-${Date.now()}`);
        const nextSamples = existing ? [...existing.samples, newSample].slice(0, 3) : [newSample];
        const terms = existing && existing.terms.length > 0 ? existing.terms : [entry.term];

        const res = await fetch(`/api/slots/${slotIndex}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            terms,
            meaning: existing?.meaning || entry.meaning,
            style: 'tsl_natural',
            region: entry.region,
            nmmHint: existing?.nmmHint || entry.nmmNote,
            samples: nextSamples,
            linkedLexiconId: entry.id,
          }),
        });
        const data = (await res.json()) as { slots?: PersonalSlot[]; error?: string };
        if (!res.ok) {
          onAlert(data.error ?? `儲存「${entry.term}」骨架失敗。`);
          break;
        }
        if (data.slots) {
          currentSlots = data.slots;
          onSlotsUpdated(data.slots);
        }

        // Find next missing skeleton entry that hasn't been drafted yet
        if (!autoNextMissing || batchStopRequestedRef.current) {
          setLiveCaptionHint(`已完成「${entry.term}」骨架（${nextSamples.length} / 3），可按「全部發佈詞庫」一次送出！`);
          onAnnounce(`已擷取「${entry.term}」骨架，可按「全部發佈詞庫」寫入資料庫。`);
          break;
        }

        const draftedIds = new Set(currentSlots.map((s) => s.linkedLexiconId).filter(Boolean));
        const draftedTerms = new Set(currentSlots.map((s) => s.term));
        const currentPool = missingSkeletonEntries;
        const startPos = currentPool.findIndex((e) => e.id === entry.id);
        const orderedPool =
          startPos >= 0
            ? [...currentPool.slice(startPos + 1), ...currentPool.slice(0, startPos)]
            : currentPool;
        const nextMissing: LexiconEntry | undefined = orderedPool.find(
          (e) => e.id !== entry.id && !draftedIds.has(e.id) && !draftedTerms.has(e.term)
        );

        if (!nextMissing) {
          setLiveCaptionHint('太棒了！目前篩選的缺骨架清單已全部拍完，點擊「全部發佈詞庫」即可一次更新！');
          onAnnounce('所有缺骨架詞條皆已拍攝完成，請按「全部發佈詞庫」一次送出！');
          break;
        }

        setLiveCaptionHint(`已完成「${entry.term}」✓ 即將自動拍下一個「${nextMissing.term}」…`);
        onAnnounce(`完成「${entry.term}」，自動接續拍攝「${nextMissing.term}」`);
        await new Promise((r) => setTimeout(r, 850));
        currentEntry = nextMissing;
      }
    } finally {
      setBatchMissingRunning(false);
      setRecordCountdown(0);
      setIsCapturingFrames(false);
      setRecordingSlotIndex(null);
      setRecordingLabel('');
    }
  };

  const isCurator = contributor?.role === 'curator';

  // Lexicon entries that currently have ZERO skeletons (regular users never customize fixed digits/English!)
  const missingSkeletonEntries = useMemo(() => {
    const empty = lexiconEntries.filter(
      (e) =>
        (!e.canonicalMotions || e.canonicalMotions.length === 0) &&
        (isCurator || (e.category !== '數字（固定）' && e.category !== '英文（固定）'))
    );
    return empty.filter((e) => {
      if (missingFilter === 'digits') return e.category === '數字（固定）';
      if (missingFilter === 'english') return e.category === '英文（固定）';
      if (missingFilter === 'tsl') {
        return e.category !== '數字（固定）' && e.category !== '英文（固定）';
      }
      return true;
    });
  }, [lexiconEntries, missingFilter, isCurator]);

  const quickVoteFromToken = async (
    entryId: number,
    voteType: 'confirm' | 'reject',
    synonymId?: number
  ) => {
    const res = await fetch('/api/votes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        synonymId
          ? { targetType: 'synonym', targetId: synonymId, voteType: voteType === 'confirm' ? 'synonym_up' : 'reject' }
          : { targetType: 'entry', targetId: entryId, voteType }
      ),
    });
    const data = (await res.json()) as { entries?: LexiconEntry[]; message?: string; error?: string };
    if (!res.ok) {
      onAlert(data.error ?? '投票失敗。');
      return;
    }
    if (data.entries) {
      onEntriesUpdated(data.entries);
      // Immediately refresh topSynonyms ordering inside glossQueue too!
      const updatedEntry = data.entries.find((e) => e.id === entryId);
      if (updatedEntry) {
        const refreshedTopSynonyms = [
          { term: updatedEntry.term, netScore: updatedEntry.netScore },
          ...updatedEntry.synonyms.map((syn) => ({
            synonymId: syn.id,
            term: syn.synonymTerm,
            netScore: syn.netScore,
          })),
        ].sort((a, b) => b.netScore - a.netScore);

        setGlossQueue((prev) =>
          prev.map((tok) =>
            tok.lexiconEntryId === entryId
              ? { ...tok, topSynonyms: refreshedTopSynonyms }
              : tok
          )
        );
      }
    }
    onAnnounce(data.message ?? '已完成即時投票並更新最高票排序。');
  };

  const addQuickEntryToQueue = (entry: LexiconEntry) => {
    const topSynonyms = [
      { term: entry.term, netScore: entry.netScore },
      ...entry.synonyms.map((s) => ({
        synonymId: s.id,
        term: s.synonymTerm,
        netScore: s.netScore,
      })),
    ].sort((a, b) => b.netScore - a.netScore);

    pushGlossToken({
      id: `tok-${Date.now()}-${entry.id}`,
      term: entry.topDisplayTerm, // Automatically picks highest-voted phrasing!
      source: 'lexicon',
      confidence: 1,
      style: entry.style,
      lexiconEntryId: entry.id,
      specialAction: entry.specialAction ?? null,
      nmm: entry.canonicalMotion?.nmmSummary ?? DEFAULT_NMM,
      topSynonyms,
    });
  };

  const commitSpellBuffer = () => {
    const clean = spellBuffer.trim();
    if (!clean) return;
    const resolved = resolveSymbolRun(clean.split(''));
    pushGlossToken({
      id: `tok-${Date.now()}-spell`,
      term: resolved.assembled,
      source: resolved.kind,
      confidence: 0.92,
      nmm: DEFAULT_NMM,
      topSynonyms:
        resolved.assembled.toLowerCase() !== clean.toLowerCase()
          ? [
              { term: resolved.assembled, netScore: 5 },
              { term: clean, netScore: 2 },
            ]
          : [],
    });
    setSpellBuffer('');
  };

  const openSkeletonInspector = (
    title: string,
    samples: MotionSample[],
    activeIdx = 0,
    slotIndex?: number
  ) => {
    if (samples.length === 0) {
      onAlert(`「${title}」目前尚未有骨架資料，請先點「新增骨架」錄製。`);
      return;
    }
    setInspectingSkeleton({
      title,
      samples,
      activeIdx: Math.min(activeIdx, samples.length - 1),
      slotIndex,
    });
    skeletonInspectDialogRef.current?.showModal();
  };

  const openJsonInspector = (title: string, payload: unknown) => {
    setInspectJsonTitle(title);
    setInspectJsonText(JSON.stringify(payload, null, 2));
    jsonDialogRef.current?.showModal();
  };

  const handleSpeak = (textToSpeak?: string) => {
    const text = textToSpeak ?? composeResult?.sentence ?? '';
    if (!text) return;
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
      return;
    }
    speakText(text, {
      rate: speechRate,
      language: outputLanguage,
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false),
      onError: onAlert,
    });
  };

  return (
    <div
      className={
        mobileSplitLocked
          ? 'fixed inset-0 z-40 flex h-[100dvh] flex-col bg-[var(--bg-paper)] lg:static lg:z-auto lg:mx-auto lg:grid lg:h-auto lg:max-w-none lg:grid-cols-12 lg:items-start lg:gap-6 lg:bg-transparent'
          : 'mx-auto flex max-w-2xl flex-col gap-3 lg:max-w-none lg:grid lg:grid-cols-12 lg:items-start lg:gap-6'
      }
    >
      {/* 1. Primary Camera Viewport (Top ~36-40% on mobile; Top-Left 7 cols on desktop) */}
      <section
        className={
          mobileSplitLocked
            ? 'flex shrink-0 flex-col lg:col-span-7 lg:row-start-1'
            : 'order-1 flex flex-col lg:col-span-7 lg:row-start-1'
        }
        aria-label="即時手語鏡頭溝通區"
      >
        {/* Streamlined Mobile-First Camera Card */}
        <div
          className={
            mobileSplitLocked
              ? 'flex flex-col overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-sm lg:rounded-2xl lg:border lg:shadow-none'
              : 'overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]'
          }
        >
          {/* Compact top control bar */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] px-2.5 py-2 sm:gap-2 sm:px-4 sm:py-2.5">
            <div
              className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5"
              role="group"
              aria-label="即時辨識模式"
            >
              {(
                [
                  { id: 'tsl_words', label: '手語' },
                  { id: 'digits', label: '數字 0–10' },
                  { id: 'english', label: '英文 A–Z' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={recognitionMode === m.id}
                  onClick={() => setRecognitionMode(m.id)}
                  className={`min-h-[34px] rounded-lg px-2.5 text-xs font-bold transition-colors sm:min-h-[36px] sm:px-3 ${
                    recognitionMode === m.id
                      ? 'bg-[var(--ink-primary)] text-white'
                      : 'text-[var(--ink-secondary)] hover:bg-white'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              {/* Mobile-only 1-tap 40/60 split-screen lock toggle */}
              <button
                type="button"
                aria-pressed={mobileSplitLocked}
                onClick={() => setMobileSplitLocked((v) => !v)}
                className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 text-xs font-bold transition-colors lg:hidden ${
                  mobileSplitLocked
                    ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-white'
                    : 'border-[var(--border-strong)] bg-white text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]'
                }`}
                title="在手機上鎖定上方 40% 鏡頭、下方 60% 翻譯文字與操作按鈕"
              >
                <PanelTop className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{mobileSplitLocked ? '解除鎖定' : '鎖定分屏'}</span>
              </button>
              {cameraActive && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const next = facingMode === 'user' ? 'environment' : 'user';
                      setFacingMode(next);
                      setMirrored(next === 'user');
                      void startCamera(next);
                    }}
                    className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-muted)] sm:min-h-[38px] sm:min-w-[38px]"
                    aria-label="切換前後鏡頭"
                    title="切換前後鏡頭"
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setMirrored((m) => !m)}
                    aria-pressed={mirrored}
                    aria-label="鏡像翻轉"
                    title="鏡像翻轉"
                    className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-muted)] sm:min-h-[38px] sm:min-w-[38px]"
                  >
                    <FlipHorizontal2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={cameraLoading}
                onClick={() => (cameraActive ? stopCamera() : void startCamera())}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-colors sm:min-h-[40px] sm:px-3.5 sm:text-sm ${
                  cameraActive
                    ? 'bg-[var(--accent-reject)] text-white hover:opacity-90'
                    : 'bg-[var(--accent-sign)] text-white hover:bg-[var(--accent-sign-hover)]'
                }`}
              >
                {cameraLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : cameraActive ? (
                  <CameraOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Camera className="h-4 w-4" aria-hidden="true" />
                )}
                {cameraLoading ? '載入中…' : cameraActive ? '關閉鏡頭' : '開啟鏡頭'}
              </button>
            </div>
          </div>

          {/* Video + Skeleton Canvas Container (compact ~34-36dvh on phones so Translation card sits right below in 1 screen!) */}
          <div
            className={
              mobileSplitLocked
                ? 'relative h-[30dvh] min-h-[175px] w-full bg-[#101e1b] lg:aspect-[4/3] lg:h-auto'
                : 'relative h-[33dvh] min-h-[196px] max-h-[280px] w-full bg-[#101e1b] sm:aspect-[4/3] sm:h-auto sm:max-h-none'
            }
          >
            <video
              ref={videoRef}
              playsInline
              muted
              className={`h-full w-full object-cover ${mirrored ? '-scale-x-100' : ''} ${
                cameraActive ? 'opacity-100' : 'opacity-0'
              }`}
            />
            <canvas
              ref={overlayCanvasRef}
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 h-full w-full object-cover ${
                mirrored ? '-scale-x-100' : ''
              }`}
            />

            {/* Framing Guide (Live Transcribe style) */}
            {cameraActive && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-3 rounded-2xl border-2 border-dashed border-white/30"
              >
                <div className="absolute left-2.5 top-2 flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md bg-black/60 px-2 py-0.5 text-[11px] font-medium text-white">
                    {handsVisible ? '偵測手部中' : '請讓臉與手入鏡'}
                  </span>
                  {liveDetectBadge && (
                    <span className="rounded-md bg-[var(--accent-sign)] px-2.5 py-0.5 text-xs font-bold text-white shadow">
                      {liveDetectBadge}
                    </span>
                  )}
                  {tripleClearProgress && (
                    <span className="rounded-md bg-[var(--accent-nmm)] px-2.5 py-0.5 text-xs font-bold text-white shadow">
                      重複「{tripleClearProgress.term}」{tripleClearProgress.count} / 3（再 {3 - tripleClearProgress.count} 次清畫面）
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Clean idle prompt when camera is off */}
            {!cameraActive && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center text-white sm:gap-3 sm:px-6">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--accent-sign)]/25 text-[#88e2d3] sm:h-14 sm:w-14">
                  <Hand className="h-5 w-5 sm:h-7 sm:w-7" aria-hidden="true" />
                </div>
                <p className="max-w-sm text-sm font-bold sm:text-base">
                  開啟鏡頭，即時把台灣手語轉成文字與語音
                </p>
                <p className="hidden max-w-sm text-xs text-white/70 sm:block">
                  手機、平板、電腦皆適用；只分析骨架與臉部語氣，不存影音檔。
                </p>
                <button
                  type="button"
                  disabled={cameraLoading}
                  onClick={() => void startCamera()}
                  className="mt-1 inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[var(--accent-sign)] px-5 text-xs font-bold text-white hover:bg-[var(--accent-sign-hover)] sm:min-h-[46px] sm:px-6 sm:text-sm"
                >
                  <Camera className="h-4 w-4" aria-hidden="true" />
                  開始比手語轉文字
                </button>
              </div>
            )}

            {/* Recording countdown / active banner */}
            {(recordCountdown > 0 || isCapturingFrames) && (
              <div
                role="status"
                className="absolute inset-0 flex flex-col items-center justify-center bg-black/50 text-white"
              >
                <p className="text-sm font-semibold tracking-wide">
                  {recordingLabel || `手語 #${recordingSlotIndex}`} 骨架錄製（不存影音）
                </p>
                <p className="tabular-nums mt-2 text-5xl font-bold text-[#ffd18c]">
                  {recordCountdown > 0 ? recordCountdown : '比出手語…'}
                </p>
                {batchMissingRunning && (
                  <button
                    type="button"
                    onClick={() => {
                      batchStopRequestedRef.current = true;
                    }}
                    className="mt-4 inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--accent-reject)] px-4 text-xs font-bold text-white shadow"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    停止連續拍攝
                  </button>
                )}
              </div>
            )}

            {/* Compact Live NMM Tone Pill */}
            {cameraActive && (liveNmm.browRaise > 0.45 || liveNmm.browFurrow > 0.45 || Math.abs(liveNmm.headYaw) > 0.35 || liveNmm.smile > 0.55) && (
              <div className="absolute right-3 top-3 rounded-lg bg-black/65 px-2.5 py-1 text-[11px] font-bold text-[#ffd18c] backdrop-blur-sm">
                {Math.abs(liveNmm.headYaw) > 0.35
                  ? '搖頭・否定'
                  : liveNmm.browRaise > 0.45
                    ? '挑眉・疑問'
                    : liveNmm.browFurrow > 0.45
                      ? '皺眉・詢問'
                      : '微笑・友善'}
              </div>
            )}

            {/* Live Detected Gloss Strip inside Camera bottom so eyes stay on frame */}
            {cameraActive && glossQueue.length > 0 && (
              <div className="pointer-events-none absolute inset-x-2.5 bottom-2 flex flex-wrap items-center gap-1">
                {glossQueue.slice(-4).map((g) => (
                  <span
                    key={g.id}
                    className="rounded-md bg-black/75 px-2 py-0.5 text-xs font-bold text-[#9cf2e3] shadow"
                  >
                    {g.term}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Slim Live Caption Bar */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 bg-[var(--ink-primary)] px-3 py-2 text-white sm:flex-nowrap sm:px-3.5 sm:py-2.5">
            <p className="truncate text-xs font-medium sm:text-sm">{liveCaptionHint}</p>
            <div className="flex shrink-0 items-center gap-2.5 text-[11px]">
              <label className="inline-flex cursor-pointer items-center gap-1">
                <input
                  type="checkbox"
                  checked={autoLiveCompose}
                  onChange={(e) => setAutoLiveCompose(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent-sign)]"
                />
                自動組句
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1">
                <input
                  type="checkbox"
                  checked={autoSpeakOnCompose}
                  onChange={(e) => setAutoSpeakOnCompose(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent-sign)]"
                />
                自動說話
              </label>
              <label
                className="inline-flex cursor-pointer items-center gap-1"
                title="勾選後，連續重複比 3 次已啟用此特殊功能的詞彙（如「清除」），自動清空翻譯句子與發聲畫面"
              >
                <input
                  type="checkbox"
                  checked={enableTripleClear}
                  onChange={(e) => setEnableTripleClear(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent-nmm)]"
                />
                3 次清除畫面
              </label>
            </div>
          </div>

          {/* Digits 0-10 One-Click Recalibration Strip — Curator ONLY (hidden from regular users) */}
          {recognitionMode === 'digits' && isCurator && (
            <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-paper)] px-4 py-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[var(--ink-primary)]">
                  點任一數字新增你的比法骨架（每個數字最多可存 3 個骨架）
                </span>
                <span className="text-[11px] text-[var(--accent-sign)]">
                  常用校正：5、6、7、10
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].map((digit) => {
                  const personalSlot = slots.find(
                    (s) => s.term === digit || s.terms.includes(digit)
                  );
                  const lexEntry = lexiconEntries.find(
                    (e) => e.category === '數字（固定）' && e.term === digit
                  );
                  const skeletonCount = Math.max(
                    personalSlot?.samples.length ?? 0,
                    lexEntry?.canonicalMotions?.length ?? 0
                  );
                  const isFull = skeletonCount >= 3;
                  return (
                    <button
                      key={digit}
                      type="button"
                      disabled={recordingSlotIndex !== null || isFull}
                      onClick={() => void calibrateSpecificTerm(digit)}
                      className={`tabular-nums inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 text-xs font-bold transition-colors disabled:opacity-50 ${
                        skeletonCount > 0
                          ? 'border-[var(--accent-sign)] bg-[var(--accent-sign)] text-white'
                          : ['5', '6', '7', '10'].includes(digit)
                            ? 'border-[var(--accent-nmm)] bg-[var(--accent-nmm-soft)] text-[var(--accent-nmm)] hover:bg-[var(--accent-nmm)] hover:text-white'
                            : 'border-[var(--border-subtle)] bg-white text-[var(--ink-primary)] hover:border-[var(--accent-sign)]'
                      }`}
                      title={
                        isFull
                          ? `數字 ${digit} 已達 3/3 個骨架上限，請先刪除舊骨架再新增`
                          : `點擊為數字 ${digit} 新增第 ${skeletonCount + 1} / 3 個骨架`
                      }
                    >
                      <Camera className="h-3 w-3" aria-hidden="true" />
                      <span>拍 {digit}</span>
                      {skeletonCount > 0 && (
                        <span className="rounded bg-white/20 px-1 text-[10px]">
                          {skeletonCount}/3
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* English A-Z One-Click Recalibration Strip — Curator ONLY (hidden from regular users) */}
          {recognitionMode === 'english' && isCurator && (
            <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-paper)] px-4 py-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[var(--ink-primary)]">
                  點任一英文字母新增你的比法骨架（每個字母最多可存 3 個骨架）
                </span>
              </div>
              <div className="flex flex-wrap gap-1">
                {'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => {
                  const pSlot = slots.find((s) => s.term === letter);
                  const lEntry = lexiconEntries.find(
                    (e) => e.category === '英文（固定）' && e.term === letter
                  );
                  const count = Math.max(
                    pSlot?.samples.length ?? 0,
                    lEntry?.canonicalMotions?.length ?? 0
                  );
                  const isFull = count >= 3;
                  return (
                    <button
                      key={letter}
                      type="button"
                      disabled={recordingSlotIndex !== null || isFull}
                      onClick={() => void calibrateSpecificTerm(letter)}
                      className={`inline-flex min-h-[32px] min-w-[38px] items-center justify-center gap-0.5 rounded-md border px-1.5 text-xs font-bold transition-colors disabled:opacity-50 ${
                        count > 0
                          ? 'border-[var(--accent-sign)] bg-[var(--accent-sign)] text-white'
                          : 'border-[var(--border-subtle)] bg-white text-[var(--ink-primary)] hover:border-[var(--accent-sign)]'
                      }`}
                      title={
                        isFull
                          ? `英文 ${letter} 已達 3/3 骨架上限`
                          : `點擊為英文 ${letter} 新增第 ${count + 1} / 3 個骨架`
                      }
                    >
                      <span>{letter}</span>
                      {count > 0 && <span className="text-[9px] opacity-85">{count}/3</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Digits / English Spelling Buffer Bar */}
          {(recognitionMode === 'digits' || recognitionMode === 'english' || spellBuffer) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--accent-nmm-soft)] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-[var(--accent-nmm)]">
                  {recognitionMode === 'digits' ? '數字緩衝區' : '英文拼字緩衝區'}
                </span>
                <span className="tabular-nums rounded-lg bg-white px-3 py-1 text-base font-bold tracking-wider text-[var(--ink-primary)]">
                  {spellBuffer || '（穩定比出手形約 0.6 秒自動輸入）'}
                </span>
                {spellBuffer.length >= 2 && (() => {
                  const preview = resolveSymbolRun(spellBuffer.split(''));
                  if (preview.assembled.toLowerCase() === spellBuffer.toLowerCase()) return null;
                  return (
                    <span className="rounded-lg bg-[var(--accent-sign)] px-2.5 py-1 text-xs font-bold text-white">
                      自動組字 → {preview.assembled}
                    </span>
                  );
                })()}
              </div>
              <div className="flex items-center gap-1.5">
                {recognitionMode === 'digits' && (
                  <div className="hidden items-center gap-1 sm:flex">
                    {['1', '2', '3', '6', '0'].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setSpellBuffer((b) => `${b}${d}`)}
                        className="min-h-[32px] min-w-[32px] rounded-md border border-[var(--border-subtle)] bg-white text-xs font-bold hover:bg-[var(--bg-muted)]"
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                )}
                {spellBuffer && (
                  <>
                    <button
                      type="button"
                      onClick={() => setSpellBuffer((b) => b.slice(0, -1))}
                      className="min-h-[36px] rounded-lg border border-[var(--border-subtle)] bg-white px-2.5 text-xs font-semibold"
                    >
                      退格
                    </button>
                    <button
                      type="button"
                      onClick={commitSpellBuffer}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[var(--accent-nmm)] px-3 text-xs font-semibold text-white"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      加入組句列
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 3. Collapsible「提供的手語動作」Section: order-3 AT BOTTOM on mobile (never blocks Translation!), Bottom-Left 7 cols on desktop */}
      <section
        className={
          mobileSplitLocked
            ? 'hidden lg:col-span-7 lg:col-start-1 lg:row-start-2 lg:block'
            : 'order-3 lg:col-span-7 lg:col-start-1 lg:row-start-2'
        }
        aria-label="提供的手語動作與詞庫待補清單"
      >
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <button
            type="button"
            aria-expanded={showContributeDrawer}
            onClick={() => setShowContributeDrawer((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-4 py-3.5 text-left hover:bg-[var(--bg-paper)]"
          >
            <div>
              <h2 className="text-sm font-bold text-[var(--ink-primary)] sm:text-base">
                ＋ 提供的手語動作（新增詞彙先上架，保留 7 天待管理員審查）
              </h2>
              <p className="text-xs text-[var(--ink-secondary)]">
                {slots.length > 0
                  ? `目前有 ${slots.length} 筆待發佈手語動作`
                  : '平時收合保持溝通畫面簡潔；要錄製新詞彙或補齊詞庫骨架時再展開'}
              </p>
            </div>
            <span className="shrink-0 rounded-lg bg-[var(--bg-muted)] px-2.5 py-1 text-xs font-bold text-[var(--ink-primary)]">
              {showContributeDrawer ? '收合' : '展開'}
            </span>
          </button>

          {showContributeDrawer && (
            <div className="border-t border-[var(--border-subtle)] p-4">
              {!isCurator && (
                <div className="mb-3 rounded-xl border border-[var(--accent-nmm)]/35 bg-[var(--accent-nmm-soft)] px-3.5 py-2.5 text-xs text-[var(--ink-primary)]">
                  <strong className="text-[var(--accent-nmm)]">新詞彙上架須知：</strong>
                  你新增的手語詞彙會先上架並<strong>保留一週（7 天）</strong>供即時使用，經詞庫管理員審查通過後才會正式收錄進台灣手語詞彙庫；超過 7 天未通過則自動下架。
                </div>
              )}

              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[var(--ink-secondary)]">
                  單一手語可定義 1～5 個詞彙、儲存 1～3 組純字符骨架（不存影音）。
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {slots.length > 0 && (
                    <button
                      type="button"
                      disabled={publishingAll || publishingSlotIndex !== null}
                      onClick={() => void publishAllSlots()}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--ink-primary)] px-3.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50"
                    >
                      {publishingAll ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {publishingAll
                        ? publishAllProgress || '全部發佈中…'
                        : `全部發佈詞庫（${slots.length} 筆）`}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={recordingSlotIndex !== null}
                    onClick={() => void startRecordForSlot(nextPersonalSignIndex)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[var(--accent-sign)] px-3 text-xs font-bold text-white hover:bg-[var(--accent-sign-hover)] disabled:opacity-50"
                  >
                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                    錄製新手語動作
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditSlot(nextPersonalSignIndex)}
                    className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-white px-3 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    手動新增定義
                  </button>
                </div>
              </div>

          {slots.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-paper)] p-5 text-center">
              <p className="text-sm font-semibold text-[var(--ink-primary)]">
                目前沒有待發佈的提供手語動作
              </p>
              <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                點上方「錄製新手語動作」建立新詞彙，或直接點選下方「詞庫待補骨架清單」拍攝補充骨架。
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {slots.map((slot) => {
                const termsList = slot.terms.length > 0 ? slot.terms : [slot.term];
                return (
                  <div
                    key={slot.slotIndex}
                    className="flex flex-col justify-between rounded-xl border border-[var(--accent-sign)]/35 bg-[var(--bg-paper)] p-3.5"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--ink-secondary)]">
                        <span>自訂手語 #{slot.slotIndex}</span>
                        <div className="flex items-center gap-1.5">
                          <span className="tabular-nums rounded bg-white px-1.5 py-0.5 text-[10px] text-[var(--ink-primary)]">
                            {termsList.length} / 5 詞彙
                          </span>
                          <span className="tabular-nums rounded bg-[var(--accent-sign-soft)] px-1.5 py-0.5 text-[10px] text-[var(--accent-sign)]">
                            骨架 {slot.samples.length} / 3
                          </span>
                        </div>
                      </div>

                      {/* Inline Skeleton Preview + Clickable Skeleton Pills (#1..#3) to read & inspect */}
                      {slot.samples.length > 0 && (
                        <div className="mt-2.5 flex items-start gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-white p-2">
                          {(() => {
                            const activeSkIdx = Math.min(
                              selectedSlotSkeleton[slot.slotIndex] ?? 0,
                              slot.samples.length - 1
                            );
                            const activeSample = slot.samples[activeSkIdx];
                            return (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    openSkeletonInspector(
                                      slot.term,
                                      slot.samples,
                                      activeSkIdx,
                                      slot.slotIndex
                                    )
                                  }
                                  className="shrink-0 rounded-lg focus-visible:outline-offset-2"
                                  title="點擊放大讀取檢查此骨架"
                                >
                                  <SkeletonPreview
                                    motion={activeSample}
                                    width={108}
                                    height={76}
                                    label={`${slot.term} 骨架 #${activeSkIdx + 1} 即時預覽`}
                                  />
                                </button>
                                <div className="flex flex-1 flex-col gap-1.5">
                                  <div className="flex flex-wrap items-center gap-1 text-[10px]">
                                    {slot.samples.map((sm, sIdx) => (
                                      <span
                                        key={sm.id || sIdx}
                                        className="inline-flex items-center overflow-hidden rounded-md border border-[var(--accent-sign)]/40 bg-[var(--bg-paper)]"
                                      >
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setSelectedSlotSkeleton((prev) => ({
                                              ...prev,
                                              [slot.slotIndex]: sIdx,
                                            }));
                                            openSkeletonInspector(
                                              slot.term,
                                              slot.samples,
                                              sIdx,
                                              slot.slotIndex
                                            );
                                          }}
                                          className={`tabular-nums px-1.5 py-0.5 font-bold ${
                                            sIdx === activeSkIdx
                                              ? 'bg-[var(--accent-sign)] text-white'
                                              : 'text-[var(--accent-sign)] hover:bg-[var(--accent-sign-soft)]'
                                          }`}
                                          title={`點此讀取並放大檢查骨架 #${sIdx + 1}`}
                                        >
                                          骨架 #{sIdx + 1}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => void removeSlotSkeleton(slot, sIdx)}
                                          aria-label={`刪除 ${slot.term} 第 ${sIdx + 1} 組骨架`}
                                          title="刪除此組骨架"
                                          className="px-1 py-0.5 text-[var(--accent-reject)] hover:bg-[var(--accent-reject-soft)]"
                                        >
                                          ×
                                        </button>
                                      </span>
                                    ))}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openSkeletonInspector(
                                        slot.term,
                                        slot.samples,
                                        activeSkIdx,
                                        slot.slotIndex
                                      )
                                    }
                                    className="self-start text-[11px] font-semibold text-[var(--accent-sign)] underline underline-offset-2 hover:opacity-80"
                                  >
                                    放大讀取檢查骨架（{activeSample.frameCount} 幀）
                                  </button>
                                </div>
                              </>
                            );
                          })()}
                        </div>
                      )}

                      {/* Click any of the 1..5 words defined for this sign to push directly to compose queue */}
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {termsList.map((word, wIdx) => (
                          <button
                            key={word}
                            type="button"
                            onClick={() =>
                              pushGlossToken({
                                id: `tok-${Date.now()}-slot-${slot.slotIndex}-${wIdx}`,
                                term: word,
                                source: 'slot',
                                confidence: 1,
                                style: slot.style,
                                slotIndex: slot.slotIndex,
                                lexiconEntryId: slot.linkedLexiconId,
                                nmm: slot.samples[0]?.nmmSummary ?? DEFAULT_NMM,
                                topSynonyms: termsList.map((tw, i) => ({
                                  term: tw,
                                  netScore: Number((5 - i).toFixed(1)),
                                })),
                              })
                            }
                            className={`inline-flex min-h-[32px] items-center rounded-lg px-2.5 text-xs font-bold transition-colors ${
                              wIdx === 0
                                ? 'bg-[var(--ink-primary)] text-white hover:bg-[var(--accent-sign)]'
                                : 'border border-[var(--border-subtle)] bg-white text-[var(--ink-primary)] hover:border-[var(--accent-sign)]'
                            }`}
                            title="點擊加入待組句詞彙列"
                          >
                            {wIdx === 0 ? `主詞：${word}` : word}
                          </button>
                        ))}
                      </div>

                      {slot.meaning && (
                        <p className="mt-2 line-clamp-2 text-xs text-[var(--ink-secondary)]">
                          {slot.meaning}
                        </p>
                      )}
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                      <button
                        type="button"
                        disabled={recordingSlotIndex !== null || slot.samples.length >= 3}
                        onClick={() => void startRecordForSlot(slot.slotIndex)}
                        className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--accent-sign)] px-2.5 text-xs font-semibold text-white hover:bg-[var(--accent-sign-hover)] disabled:opacity-50"
                      >
                        <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                        {slot.samples.length >= 3 ? '骨架已滿 (3/3)' : `新增骨架 (${slot.samples.length}/3)`}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditSlot(slot.slotIndex)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-white px-2.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]"
                      >
                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        編輯 5 詞
                      </button>
                      <button
                        type="button"
                        disabled={publishingSlotIndex === slot.slotIndex}
                        onClick={() => void publishSlotToCommunity(slot)}
                        title="發佈純字符骨架與多詞定義至社群詞庫（更新後自動移出此清單）"
                        className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-white px-2.5 text-xs font-medium text-[var(--accent-sign)] hover:bg-[var(--accent-sign-soft)] disabled:opacity-50"
                      >
                        {publishingSlotIndex === slot.slotIndex ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Send className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {publishingSlotIndex === slot.slotIndex ? '更新中…' : '發佈詞庫'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          openJsonInspector(`手語 #${slot.slotIndex}「${slot.term}」純字符參數`, {
                            storagePolicy: 'zero_video_audio_text_params_only',
                            terms: termsList,
                            style: slot.style,
                            nmmHint: slot.nmmHint,
                            sampleCount: slot.samples.length,
                            firstSamplePreview: slot.samples[0]
                              ? {
                                  frameCount: slot.samples[0].frameCount,
                                  durationMs: slot.samples[0].durationMs,
                                  nmmSummary: slot.samples[0].nmmSummary,
                                  firstFrameVec: slot.samples[0].frames[0]?.vec.slice(0, 12),
                                }
                              : null,
                          })
                        }
                        title="檢視純字符骨架參數"
                        className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-white px-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-muted)]"
                      >
                        <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                        參數
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteSlot(slot.slotIndex)}
                        aria-label={`刪除自訂手語 ${slot.term}`}
                        className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-white px-2 text-xs font-medium text-[var(--accent-reject)] hover:bg-[var(--accent-reject-soft)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        刪除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Lexicon entries lacking skeletons listed right under「提供的手語動作」 */}
          <div className="mt-4 border-t border-[var(--border-subtle)] pt-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  台灣手語詞彙庫・缺乏骨架待補清單（
                  <span className="tabular-nums text-[var(--accent-nmm)]">
                    {missingSkeletonEntries.length}
                  </span>{' '}
                  項）
                </h3>
                <p className="text-[11px] text-[var(--ink-secondary)]">
                  以下詞庫詞條目前尚未有骨架參數；點一下「拍骨架」錄製後，再按「發佈詞庫」即可補齊並自動從待補清單移除。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
                  <input
                    type="checkbox"
                    checked={autoNextMissing}
                    onChange={(e) => setAutoNextMissing(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent-sign)]"
                  />
                  抓完自動下一個
                </label>
                {batchMissingRunning && (
                  <button
                    type="button"
                    onClick={() => {
                      batchStopRequestedRef.current = true;
                    }}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-[var(--accent-reject)] px-2.5 text-[11px] font-bold text-white"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                    停止連續拍攝
                  </button>
                )}
                {isCurator && (
                  <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5 text-[11px]">
                    {(
                      [
                        { id: 'all', label: '全部' },
                        { id: 'tsl', label: '手語詞' },
                        { id: 'digits', label: '數字' },
                        { id: 'english', label: '英文' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        aria-pressed={missingFilter === f.id}
                        onClick={() => setMissingFilter(f.id)}
                        className={`rounded-md px-2 py-1 font-semibold ${
                          missingFilter === f.id
                            ? 'bg-[var(--ink-primary)] text-white'
                            : 'text-[var(--ink-secondary)] hover:bg-white'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {missingSkeletonEntries.length === 0 ? (
              <p className="rounded-xl bg-[var(--accent-sign-soft)] px-3 py-2.5 text-xs font-semibold text-[var(--accent-sign)]">
                此分類所有詞彙皆已具備骨架參數！
              </p>
            ) : (
              <div className="flex max-h-[210px] flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-2.5">
                {missingSkeletonEntries.map((entry) => {
                  const hasDraft = slots.some(
                    (s) => s.linkedLexiconId === entry.id || s.term === entry.term
                  );
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      disabled={recordingSlotIndex !== null}
                      onClick={() => void recordMissingLexiconEntry(entry)}
                      className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                        hasDraft
                          ? 'border-[var(--accent-sign)] bg-[var(--accent-sign-soft)] text-[var(--accent-sign)]'
                          : 'border-[var(--border-subtle)] bg-white text-[var(--ink-primary)] hover:border-[var(--accent-nmm)] hover:bg-[var(--accent-nmm-soft)]'
                      }`}
                      title={`為「${entry.term}」（${entry.category}）拍攝骨架參數`}
                    >
                      <Camera className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{entry.term}</span>
                      <span className="rounded bg-[var(--bg-muted)] px-1 text-[10px] text-[var(--ink-secondary)]">
                        {hasDraft ? '已拍待發佈' : '缺骨架'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          </div>
          )}
        </div>
      </section>

      {/* 2. Composed Sentence & Voice + Gloss Queue: order-2 IMMEDIATELY BELOW CAMERA on mobile (Bottom 60% scrollable when locked; Right 5 cols on desktop) */}
      <section
        className={
          mobileSplitLocked
            ? 'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3 lg:col-span-5 lg:col-start-8 lg:row-span-2 lg:overflow-visible lg:p-0'
            : 'order-2 flex flex-col gap-3 lg:col-span-5 lg:col-start-8 lg:row-span-2 lg:gap-4'
        }
        aria-label="即時句子與語音播報"
      >
        {/* Primary Speak & Big Sentence Card (IMMEDIATELY under Camera on mobile — fits in 1 screen with ZERO scroll!) */}
        <div className="rounded-2xl border-2 border-[var(--accent-sign)]/35 bg-[var(--bg-surface)] p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-[var(--accent-sign)]">翻譯句子與發聲</h2>
              {tripleClearProgress && (
                <span className="tabular-nums rounded-full bg-[var(--accent-nmm)] px-2.5 py-0.5 text-[11px] font-bold text-white">
                  「{tripleClearProgress.term}」{tripleClearProgress.count}/3
                </span>
              )}
            </div>
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5" role="group" aria-label="翻譯輸出語言">
              {(
                [
                  { id: 'zh-TW', label: '繁中' },
                  { id: 'en', label: 'EN' },
                  { id: 'bilingual', label: '雙語' },
                ] as const
              ).map((lang) => (
                <button
                  key={lang.id}
                  type="button"
                  aria-pressed={outputLanguage === lang.id}
                  onClick={() => setOutputLanguage(lang.id)}
                  className={`min-h-[28px] rounded-md px-2.5 text-xs font-bold ${
                    outputLanguage === lang.id
                      ? 'bg-[var(--ink-primary)] text-white'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-muted)]'
                  }`}
                >
                  {lang.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-2.5 min-h-[76px] rounded-xl bg-[var(--bg-paper)] p-3.5">
            {composeResult ? (
              <>
                <p className="whitespace-pre-line text-2xl font-bold leading-snug text-[var(--ink-primary)]">
                  {composeResult.sentence}
                </p>
                {composeResult.alternatives.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {composeResult.alternatives.map((alt) => (
                      <button
                        key={alt}
                        type="button"
                        onClick={() =>
                          setComposeResult((prev) => (prev ? { ...prev, sentence: alt } : prev))
                        }
                        className="rounded-lg border border-[var(--border-subtle)] bg-white px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--accent-sign)] hover:text-[var(--ink-primary)]"
                      >
                        {alt}
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
                對鏡頭比出手語，或點選下方常用詞，系統會即時組成自然口語並支援語音發聲。
              </p>
            )}
          </div>

          {/* Primary Mobile Thumb-Friendly Action Rows */}
          <div className="mt-3 grid grid-cols-12 gap-2">
            <button
              type="button"
              disabled={!composeResult || !isSpeechSupported()}
              onClick={() => handleSpeak()}
              className="col-span-6 inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-[var(--ink-primary)] px-3 text-sm font-bold text-white hover:opacity-90 disabled:opacity-40 sm:text-base"
            >
              {speaking ? (
                <VolumeX className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Volume2 className="h-5 w-5" aria-hidden="true" />
              )}
              {speaking ? '停止發聲' : '播放說話'}
            </button>

            <button
              type="button"
              disabled={!composeResult}
              onClick={() => fullscreenDialogRef.current?.showModal()}
              className="col-span-6 inline-flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-white px-3 text-sm font-bold text-[var(--ink-primary)] hover:bg-[var(--bg-muted)] disabled:opacity-40"
            >
              <Expand className="h-4 w-4" aria-hidden="true" />
              大字展示
            </button>
          </div>

          <div className="mt-2 grid grid-cols-12 gap-2">
            <button
              type="button"
              disabled={composing || glossQueue.length === 0}
              onClick={() => void handleCompose()}
              title="立即重新分析詞彙並組成句子"
              aria-label="AI 分析組句"
              className="col-span-7 inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-[var(--accent-sign)] px-3 text-xs font-bold text-white hover:bg-[var(--accent-sign-hover)] disabled:opacity-40 sm:text-sm"
            >
              {composing ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="h-4 w-4" aria-hidden="true" />
              )}
              {composing ? '組句中…' : 'AI 分析組句'}
            </button>

            <button
              type="button"
              disabled={!composeResult && glossQueue.length === 0 && !spellBuffer}
              onClick={() => clearTranslationScreen()}
              title="停止語音並清除目前的翻譯句子與已比詞彙"
              aria-label="清除翻譯句子與發聲畫面"
              className="col-span-5 inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-[var(--accent-reject)]/45 bg-[var(--accent-reject-soft)] px-3 text-xs font-bold text-[var(--accent-reject)] hover:bg-[var(--accent-reject)] hover:text-white disabled:opacity-40 sm:text-sm"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              清除
            </button>
          </div>
        </div>

        {/* Compact Live Gloss Queue + Quick-Tap TSL Chips */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">
              已比詞彙（{glossQueue.length}）
            </h2>
            <div className="flex items-center gap-2">
              <div className="inline-flex items-center gap-1 text-[11px]">
                <span className="text-[var(--ink-secondary)]">語速</span>
                {[0.8, 1.0, 1.2].map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={speechRate === r}
                    onClick={() => setSpeechRate(r)}
                    className={`tabular-nums rounded px-1.5 py-0.5 font-semibold ${
                      speechRate === r
                        ? 'bg-[var(--accent-sign)] text-white'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-muted)]'
                    }`}
                  >
                    {r}x
                  </button>
                ))}
              </div>
              {glossQueue.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearTranslationScreen()}
                  className="rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-muted)]"
                >
                  清空
                </button>
              )}
            </div>
          </div>

          {glossQueue.length > 0 && (
            <ol className="mb-3 flex flex-col gap-2">
              {glossQueue.map((tok, index) => (
                <li
                  key={tok.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="tabular-nums inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--ink-primary)] text-[11px] font-bold text-white">
                        {index + 1}
                      </span>
                      <span className="text-base font-bold text-[var(--ink-primary)]">
                        {tok.term}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const nextIdx =
                            (TONE_CYCLE.indexOf(tok.nmm.toneTag) + 1) % TONE_CYCLE.length;
                          const nextTag = TONE_CYCLE[nextIdx];
                          setGlossQueue((prev) =>
                            prev.map((item) =>
                              item.id === tok.id
                                ? { ...item, nmm: { ...item.nmm, toneTag: nextTag } }
                                : item
                            )
                          );
                        }}
                        title="點擊切換臉部表情語氣"
                        className="rounded-full bg-[var(--accent-nmm-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-nmm)]"
                      >
                        {TONE_LABELS[tok.nmm.toneTag]}
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      {(() => {
                        const matchedSamples =
                          (tok.slotIndex
                            ? slots.find((s) => s.slotIndex === tok.slotIndex)?.samples
                            : undefined) ??
                          (tok.lexiconEntryId
                            ? lexiconEntries.find((e) => e.id === tok.lexiconEntryId)
                                ?.canonicalMotions
                            : undefined) ??
                          [];
                        if (matchedSamples.length === 0) return null;
                        return (
                          <button
                            type="button"
                            onClick={() =>
                              openSkeletonInspector(
                                tok.term,
                                matchedSamples,
                                0,
                                tok.slotIndex ?? undefined
                              )
                            }
                            title="點擊讀取檢查骨架"
                            className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-[var(--accent-sign)]/40 bg-[var(--accent-sign-soft)] px-2 text-[11px] font-bold text-[var(--accent-sign)] hover:bg-[var(--accent-sign)] hover:text-white"
                          >
                            <Hand className="h-3 w-3" aria-hidden="true" />
                            讀骨架
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() =>
                          setGlossQueue((prev) => prev.filter((item) => item.id !== tok.id))
                        }
                        aria-label={`移除 ${tok.term}`}
                        className="inline-flex min-h-[30px] items-center rounded-lg border border-[var(--border-subtle)] bg-white px-2 text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-muted)]"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Top-voted synonyms row for 1-tap fast confirmation */}
                  {tok.topSynonyms.length > 1 && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      {tok.topSynonyms.slice(0, 4).map((syn) => {
                        const active = tok.term === syn.term;
                        return (
                          <button
                            key={syn.term}
                            type="button"
                            onClick={() => {
                              setGlossQueue((prev) =>
                                prev.map((item) =>
                                  item.id === tok.id ? { ...item, term: syn.term } : item
                                )
                              );
                              if (tok.lexiconEntryId && syn.synonymId) {
                                void quickVoteFromToken(
                                  tok.lexiconEntryId,
                                  'confirm',
                                  syn.synonymId
                                );
                              }
                            }}
                            className={`inline-flex min-h-[26px] items-center gap-1 rounded-full px-2 text-[11px] font-semibold ${
                              active
                                ? 'bg-[var(--accent-sign)] text-white'
                                : 'border border-[var(--border-subtle)] bg-white text-[var(--ink-primary)] hover:border-[var(--accent-sign)]'
                            }`}
                          >
                            {active && <Check className="h-3 w-3" aria-hidden="true" />}
                            <span>{syn.term}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}

          {/* Compact 1-tap Common TSL Words (always includes active specialAction gestures like「清除」) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-[var(--ink-secondary)]">常用詞：</span>
            {(() => {
              const tslOnly = lexiconEntries.filter(
                (e) => e.category !== '數字（固定）' && e.category !== '英文（固定）'
              );
              const specialOnes = tslOnly.filter((e) => e.specialAction === 'clear_screen_3x');
              const regularOnes = tslOnly.filter((e) => e.specialAction !== 'clear_screen_3x');
              return [...regularOnes.slice(0, 7), ...specialOnes.slice(0, 2)];
            })().map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => addQuickEntryToQueue(entry)}
                title={
                  entry.specialAction === 'clear_screen_3x'
                    ? '特殊功能：連續比（或連點）3 次清除翻譯句子與發聲畫面'
                    : undefined
                }
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-full border px-3 text-xs font-semibold ${
                  entry.specialAction === 'clear_screen_3x'
                    ? 'border-[var(--accent-nmm)] bg-[var(--accent-nmm-soft)] text-[var(--accent-nmm)] hover:bg-[var(--accent-nmm)] hover:text-white'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:border-[var(--accent-sign)] hover:bg-[var(--accent-sign-soft)]'
                }`}
              >
                <span>{entry.topDisplayTerm}</span>
                {entry.specialAction === 'clear_screen_3x' && (
                  <span className="text-[10px] opacity-85">×3清</span>
                )}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Native <dialog>: Edit / Define Personal Sign (1..5 different terms per sign) */}
      <dialog ref={editDialogRef} aria-labelledby="edit-slot-title">
        <form onSubmit={saveSlotDefinition} className="p-5">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
            <h2 id="edit-slot-title" className="text-lg font-bold text-[var(--ink-primary)]">
              定義手語 #{editingSlotIndex}（本動作最多定義 5 個詞彙）
            </h2>
            <button
              type="button"
              onClick={() => editDialogRef.current?.close()}
              aria-label="關閉視窗"
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-[var(--bg-muted)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-4 flex flex-col gap-3">
            {slotFormError && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--accent-reject)]/40 bg-[var(--accent-reject-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-reject)]"
              >
                {slotFormError}
              </div>
            )}
            {editSamples.length > 0 && (
              <div className="flex items-center gap-3 rounded-xl bg-[var(--bg-paper)] p-3">
                <SkeletonPreview motion={editSamples[editSamples.length - 1]} width={128} height={90} />
                <div className="text-xs text-[var(--ink-secondary)]">
                  <p className="font-semibold text-[var(--ink-primary)]">
                    已擷取 {editSamples.length} 組純字符骨架參數
                  </p>
                  <p className="mt-0.5">只保存 24 幀正規化關節座標與臉部語氣數值，不存影音檔。</p>
                </div>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-[var(--ink-primary)]">
                  本手語對應詞彙（<span className="tabular-nums text-[var(--accent-sign)]">{editTerms.length} / 5</span>，中／英／數皆可）
                </span>
                {editTerms.length < 5 && (
                  <button
                    type="button"
                    onClick={() => setEditTerms((prev) => [...prev, ''])}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-[var(--accent-sign-soft)] px-2.5 text-xs font-semibold text-[var(--accent-sign)] hover:opacity-85"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    新增第 {editTerms.length + 1} 個詞彙
                  </button>
                )}
              </div>

              <div className="mt-2 flex flex-col gap-2">
                {editTerms.map((termVal, tIdx) => (
                  <div key={tIdx} className="flex items-center gap-2">
                    <label htmlFor={`sign-term-${tIdx}`} className="tabular-nums w-14 shrink-0 text-xs font-semibold text-[var(--ink-secondary)]">
                      {tIdx === 0 ? '主詞 #1' : `詞彙 #${tIdx + 1}`}
                    </label>
                    <input
                      id={`sign-term-${tIdx}`}
                      type="text"
                      required={tIdx === 0}
                      maxLength={36}
                      value={termVal}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditTerms((prev) => prev.map((item, i) => (i === tIdx ? val : item)));
                      }}
                      placeholder={
                        tIdx === 0
                          ? '例：吃飯（主要預設詞彙）'
                          : '例：用餐、肚子餓、Food、101'
                      }
                      className="flex-1 rounded-xl border border-[var(--border-strong)] px-3 py-2 text-sm"
                    />
                    {editTerms.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditTerms((prev) => prev.filter((_, i) => i !== tIdx))
                        }
                        aria-label={`移除第 ${tIdx + 1} 個詞彙`}
                        className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--accent-reject)] hover:bg-[var(--accent-reject-soft)]"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="slot-meaning" className="block text-sm font-semibold text-[var(--ink-primary)]">
                比法與語意補充
              </label>
              <input
                id="slot-meaning"
                type="text"
                maxLength={200}
                value={editMeaning}
                onChange={(e) => setEditMeaning(e.target.value)}
                placeholder="例如：右手模擬扒飯靠近嘴邊，搭配挑眉表示問句"
                className="mt-1 w-full rounded-xl border border-[var(--border-subtle)] px-3 py-2.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="slot-region" className="block text-sm font-semibold text-[var(--ink-primary)]">
                地區慣用
              </label>
              <select
                id="slot-region"
                value={editRegion}
                onChange={(e) => setEditRegion(e.target.value as SignRegion)}
                className="mt-1 w-full rounded-xl border border-[var(--border-subtle)] bg-white px-3 py-2.5 text-sm"
              >
                <option value="general">全台通用</option>
                <option value="north">北部慣用</option>
                <option value="central">中部慣用</option>
                <option value="south">南部慣用</option>
              </select>
            </div>

            <div>
              <label htmlFor="slot-nmm" className="block text-sm font-semibold text-[var(--ink-primary)]">
                臉部表情與身體姿態提示（非手控 NMM）
              </label>
              <input
                id="slot-nmm"
                type="text"
                maxLength={140}
                value={editNmmHint}
                onChange={(e) => setEditNmmHint(e.target.value)}
                placeholder="例如：挑眉表示疑問、微笑點頭加強禮貌"
                className="mt-1 w-full rounded-xl border border-[var(--border-subtle)] px-3 py-2.5 text-sm"
              />
            </div>
          </div>

          <div className="mt-5 flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              onClick={() => editDialogRef.current?.close()}
              className="min-h-[42px] rounded-xl border border-[var(--border-subtle)] px-4 text-sm font-semibold"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={savingSlot}
              className="min-h-[42px] rounded-xl bg-[var(--accent-sign)] px-5 text-sm font-bold text-white hover:bg-[var(--accent-sign-hover)] disabled:opacity-50"
            >
              {savingSlot ? '儲存中…' : '儲存詞彙參數'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Native <dialog>: Enlarged Skeleton Reader & Quality Inspector */}
      <dialog ref={skeletonInspectDialogRef} aria-labelledby="skeleton-inspect-title">
        {inspectingSkeleton && (() => {
          const sample = inspectingSkeleton.samples[inspectingSkeleton.activeIdx];
          if (!sample) return null;
          const leftFrames = sample.frames.filter((f) => f.hasLeftHand).length;
          const rightFrames = sample.frames.filter((f) => f.hasRightHand).length;
          const anyHandFrames = sample.frames.filter((f) => f.hasLeftHand || f.hasRightHand).length;
          const handPct = Math.round((anyHandFrames / Math.max(1, sample.frames.length)) * 100);
          const kbSize = (JSON.stringify(sample).length / 1024).toFixed(1);
          const targetSlot =
            inspectingSkeleton.slotIndex !== undefined
              ? slots.find((s) => s.slotIndex === inspectingSkeleton.slotIndex)
              : undefined;

          return (
            <div className="p-5">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <h2 id="skeleton-inspect-title" className="text-lg font-bold text-[var(--ink-primary)]">
                    讀取骨架檢查：「{inspectingSkeleton.title}」
                  </h2>
                  <p className="text-xs text-[var(--ink-secondary)]">
                    即時重播實際儲存的純字符骨架參數（無任何影音檔），確認手形與動作正確。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => skeletonInspectDialogRef.current?.close()}
                  aria-label="關閉骨架檢查視窗"
                  className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-[var(--bg-muted)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Switch between skeletons #1..#3 */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {inspectingSkeleton.samples.map((m, idx) => (
                    <button
                      key={m.id || idx}
                      type="button"
                      onClick={() =>
                        setInspectingSkeleton((prev) =>
                          prev ? { ...prev, activeIdx: idx } : prev
                        )
                      }
                      className={`tabular-nums min-h-[34px] rounded-lg px-3 text-xs font-bold ${
                        idx === inspectingSkeleton.activeIdx
                          ? 'bg-[var(--accent-sign)] text-white'
                          : 'border border-[var(--border-subtle)] bg-white text-[var(--ink-primary)] hover:bg-[var(--bg-muted)]'
                      }`}
                    >
                      骨架 #{idx + 1}
                    </button>
                  ))}
                </div>
                <span className="tabular-nums rounded-full bg-[var(--accent-sign-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-sign)]">
                  共 {inspectingSkeleton.samples.length} / 3 組骨架
                </span>
              </div>

              {/* Large Skeleton Animation Canvas */}
              <div className="mt-4 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
                <div className="shrink-0">
                  <SkeletonPreview
                    motion={sample}
                    width={280}
                    height={200}
                    label={`${inspectingSkeleton.title} 放大骨架 #${inspectingSkeleton.activeIdx + 1} 重播`}
                  />
                </div>

                <dl className="grid flex-1 grid-cols-2 gap-2 text-xs">
                  <div className="rounded-xl bg-[var(--bg-paper)] p-2.5">
                    <dt className="text-[var(--ink-secondary)]">有效影格數</dt>
                    <dd className="tabular-nums mt-0.5 text-base font-bold text-[var(--ink-primary)]">
                      {sample.frameCount} 幀
                    </dd>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-paper)] p-2.5">
                    <dt className="text-[var(--ink-secondary)]">手部偵測完整度</dt>
                    <dd className="tabular-nums mt-0.5 text-base font-bold text-[var(--accent-sign)]">
                      {handPct}%
                    </dd>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-paper)] p-2.5">
                    <dt className="text-[var(--ink-secondary)]">左右手偵測幀</dt>
                    <dd className="tabular-nums mt-0.5 font-bold text-[var(--ink-primary)]">
                      左 {leftFrames} ／ 右 {rightFrames}
                    </dd>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-paper)] p-2.5">
                    <dt className="text-[var(--ink-secondary)]">純字符資料量</dt>
                    <dd className="tabular-nums mt-0.5 font-bold text-[var(--ink-primary)]">
                      {kbSize} KB（0 影音）
                    </dd>
                  </div>
                  <div className="col-span-2 rounded-xl bg-[var(--accent-nmm-soft)] p-2.5">
                    <dt className="font-semibold text-[var(--accent-nmm)]">非手控表情語氣（NMM）</dt>
                    <dd className="mt-1 text-[var(--ink-primary)]">
                      判定：{TONE_LABELS[sample.nmmSummary.toneTag]}（挑眉{' '}
                      {Math.round(sample.nmmSummary.browRaise * 100)}%・微笑{' '}
                      {Math.round(sample.nmmSummary.smile * 100)}%・搖頭{' '}
                      {Math.round(sample.nmmSummary.headShake * 100)}%）
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                {targetSlot ? (
                  <button
                    type="button"
                    onClick={() => {
                      const removeIdx = inspectingSkeleton.activeIdx;
                      skeletonInspectDialogRef.current?.close();
                      void removeSlotSkeleton(targetSlot, removeIdx);
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-[var(--accent-reject)]/50 bg-[var(--accent-reject-soft)] px-3.5 text-xs font-bold text-[var(--accent-reject)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    刪除此組骨架（重錄）
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2">
                  {targetSlot && (
                    <button
                      type="button"
                      onClick={() => {
                        skeletonInspectDialogRef.current?.close();
                        void publishSlotToCommunity(targetSlot);
                      }}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--accent-sign)] px-4 text-xs font-bold text-white hover:bg-[var(--accent-sign-hover)]"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      檢查無誤・發佈詞庫
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => skeletonInspectDialogRef.current?.close()}
                    className="min-h-[40px] rounded-xl border border-[var(--border-subtle)] px-4 text-xs font-semibold"
                  >
                    關閉
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </dialog>

      {/* Native <dialog>: Inspect Pure Character/Parameter JSON */}
      <dialog ref={jsonDialogRef} aria-labelledby="json-inspect-title">
        <div className="p-5">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
            <h2 id="json-inspect-title" className="text-base font-bold text-[var(--ink-primary)]">
              {inspectJsonTitle}
            </h2>
            <button
              type="button"
              onClick={() => jsonDialogRef.current?.close()}
              aria-label="關閉參數檢視"
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-[var(--bg-muted)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <p className="mt-2 text-xs text-[var(--ink-secondary)]">
            以下為實際寫入資料庫的純字符／數值骨架與比法參數（完全不包含任何影片、圖片或音訊檔）：
          </p>
          <pre className="mt-3 max-h-[55vh] overflow-auto rounded-xl bg-[#142622] p-3.5 text-xs text-[#d6f5ee]">
            {inspectJsonText}
          </pre>
        </div>
      </dialog>

      {/* Native <dialog>: Fullscreen High-Contrast Show Card for Face-to-Face Communication */}
      <dialog ref={fullscreenDialogRef} className="fullscreen-card" aria-labelledby="fullscreen-card-title">
        <div className="flex h-full min-h-[52vh] flex-col justify-between bg-[#142622] p-6 text-white sm:p-10">
          <div className="flex items-center justify-between">
            <h2 id="fullscreen-card-title" className="text-sm font-semibold text-[#88e2d3]">
              微台灣手語｜手語轉文字、即時語音發聲
            </h2>
            <button
              type="button"
              onClick={() => fullscreenDialogRef.current?.close()}
              aria-label="關閉大字卡"
              className="inline-flex min-h-[42px] items-center gap-1 rounded-xl border border-white/25 px-3 text-sm font-semibold text-white hover:bg-white/10"
            >
              <X className="h-4 w-4" aria-hidden="true" />
              關閉
            </button>
          </div>

          <div className="my-8">
            <p className="whitespace-pre-line text-4xl font-bold leading-tight sm:text-6xl">
              {composeResult?.sentence}
            </p>
            {composeResult?.englishSentence && outputLanguage === 'zh-TW' && (
              <p className="mt-4 text-lg text-white/75">{composeResult.englishSentence}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => handleSpeak()}
              className="inline-flex min-h-[52px] items-center gap-2 rounded-xl bg-[var(--accent-sign)] px-6 text-lg font-bold text-white hover:bg-[var(--accent-sign-hover)]"
            >
              <Volume2 className="h-6 w-6" aria-hidden="true" />
              {speaking ? '停止播放' : '大聲播放說話'}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

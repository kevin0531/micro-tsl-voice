'use client';

import type { ComposeRequest, ComposeResponse } from '@/types/sign';
import { composeTslLocally } from './tsl-rule-composer';

export interface DeviceAiCapabilities {
  platformLabel: string;
  browserBuiltInAiAvailable: boolean;
  nativeBridgeReady: boolean;
  note: string;
}

export function detectDeviceAiCapabilities(): DeviceAiCapabilities {
  if (typeof window === 'undefined') {
    return {
      platformLabel: 'Server',
      browserBuiltInAiAvailable: false,
      nativeBridgeReady: false,
      note: '預設採用雲端輕量 Gemini Flash＋本地規則備援。',
    };
  }

  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);

  // Check optional future native bridge (e.g. Capacitor / Swift FoundationModels / Android ML Kit)
  const nativeBridgeReady = Boolean(
    (window as unknown as { TslNativeAI?: { compose?: unknown } }).TslNativeAI?.compose
  );

  // Non-intrusive runtime detection only (Modern Web Guidance notes browser built-in LanguageModel is single-engine volatile)
  const hasGlobalLanguageModel = Boolean(
    (window as unknown as { LanguageModel?: unknown }).LanguageModel
  );

  if (nativeBridgeReady) {
    return {
      platformLabel: isIOS ? 'iOS 原生 App Bridge' : isAndroid ? 'Android 原生 App Bridge' : '原生裝置端',
      browserBuiltInAiAvailable: true,
      nativeBridgeReady: true,
      note: '已偵測原生裝置端 AI 接口，將優先使用本機模型（0 token）。',
    };
  }

  if (isIOS) {
    return {
      platformLabel: 'iPhone / iPad Safari',
      browserBuiltInAiAvailable: false,
      nativeBridgeReady: false,
      note: 'iOS 瀏覽器無法直接呼叫 Apple Intelligence；手勢辨識 100% 本機 0 token，組句採超省 Token Gemini Flash 或離線規則引擎。',
    };
  }

  if (isAndroid) {
    return {
      platformLabel: 'Android 瀏覽器',
      browserBuiltInAiAvailable: false,
      nativeBridgeReady: false,
      note: 'Android 瀏覽器尚未開放 Gemini Nano 網頁 API；手勢辨識 100% 本機 0 token，組句採超省 Token Gemini Flash 或離線規則引擎。',
    };
  }

  return {
    platformLabel: '桌機瀏覽器',
    browserBuiltInAiAvailable: hasGlobalLanguageModel,
    nativeBridgeReady: false,
    note: hasGlobalLanguageModel
      ? '偵測到桌機瀏覽器含實驗性內建 AI 環境，預設以跨裝置穩定的 Gemini Flash＋0 token 本地規則為主。'
      : '手勢辨識 100% 瀏覽器本地 0 token；組句採超省 Token Gemini Flash，無 API Key 時自動以 0 token 台灣手語規則組句。',
  };
}

export async function composeSignSentence(
  req: ComposeRequest,
  preferOfflineRule = false
): Promise<ComposeResponse> {
  if (preferOfflineRule) {
    return composeTslLocally(req);
  }

  try {
    const res = await fetch('/api/compose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });

    if (!res.ok) {
      return composeTslLocally(req);
    }

    const data = (await res.json()) as ComposeResponse;
    return data;
  } catch {
    return composeTslLocally(req);
  }
}

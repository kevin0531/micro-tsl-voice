'use client';

import type { OutputLanguage } from '@/types/sign';

export interface SpeakOptions {
  rate?: number;
  language?: OutputLanguage;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

export function isSpeechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function stopSpeaking(): void {
  if (!isSpeechSupported()) return;
  window.speechSynthesis.cancel();
}

export function speakText(text: string, options: SpeakOptions = {}): void {
  if (!isSpeechSupported()) {
    options.onError?.('此瀏覽器不支援原生語音播放（Web Speech API）。');
    return;
  }

  const clean = text.trim();
  if (!clean) return;

  window.speechSynthesis.cancel();

  const targetLang = options.language === 'en' ? 'en-US' : 'zh-TW';
  const utterance = new SpeechSynthesisUtterance(clean);
  utterance.lang = targetLang;
  utterance.rate = options.rate ?? 1.0;
  utterance.pitch = 1.0;

  const voices = window.speechSynthesis.getVoices();
  if (voices.length > 0) {
    const exactVoice = voices.find((v) =>
      v.lang.toLowerCase().startsWith(targetLang.toLowerCase())
    );
    const fallbackVoice =
      targetLang === 'zh-TW'
        ? voices.find((v) => v.lang.toLowerCase().startsWith('zh'))
        : voices.find((v) => v.lang.toLowerCase().startsWith('en'));
    if (exactVoice || fallbackVoice) {
      utterance.voice = exactVoice ?? fallbackVoice ?? null;
    }
  }

  utterance.onstart = () => options.onStart?.();
  utterance.onend = () => options.onEnd?.();
  utterance.onerror = () => {
    options.onError?.('語音播放中斷，請再按一次「播放說話」。');
    options.onEnd?.();
  };

  window.speechSynthesis.speak(utterance);
}

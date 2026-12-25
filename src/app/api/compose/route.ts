import { NextResponse } from 'next/server';
import { GoogleGenAI, Type } from '@google/genai';
import { z } from 'zod';
import { composeTslLocally } from '@/lib/ai/tsl-rule-composer';
import { checkAndRecordRateLimit } from '@/lib/db';
import { attachContributorCookie, getOrCreateContributor } from '@/lib/security/contributor';
import { nmmSummarySchema } from '@/lib/ingestion/schema';
import type { ComposeRequest, ComposeResponse } from '@/types/sign';

const composeInputSchema = z.object({
  glosses: z
    .array(
      z.object({
        term: z.string().min(1).max(40),
        style: z.enum(['tsl_natural', 'signed_chinese']).optional(),
        confidence: z.number().min(0).max(1).optional(),
        nmm: nmmSummarySchema,
        topSynonyms: z
          .array(
            z.object({
              term: z.string().min(1).max(36),
              netScore: z.number(),
            })
          )
          .max(5)
          .optional(),
      })
    )
    .min(1)
    .max(12),
  outputLanguage: z.enum(['zh-TW', 'en', 'bilingual']).default('zh-TW'),
  dialect: z.enum(['tsl_natural', 'signed_chinese']).optional(),
});

export async function POST(request: Request) {
  const { contributor, cookieToSet } = await getOrCreateContributor();

  if (contributor.role !== 'curator') {
    const limit = checkAndRecordRateLimit(contributor.id, 'compose', 25, 60_000);
    if (!limit.allowed) {
      return attachContributorCookie(
        NextResponse.json(
          { error: `組句請求過於頻繁，請於 ${limit.retryAfterSec} 秒後再試。` },
          { status: 429 }
        ),
        cookieToSet
      );
    }
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return attachContributorCookie(
      NextResponse.json({ error: '請求格式不是有效的 JSON。' }, { status: 400 }),
      cookieToSet
    );
  }

  const parsed = composeInputSchema.safeParse(body);
  if (!parsed.success) {
    return attachContributorCookie(
      NextResponse.json({ error: '詞彙序列格式不正確，請確認至少有 1 個詞彙。' }, { status: 400 }),
      cookieToSet
    );
  }

  const reqData: ComposeRequest = parsed.data;
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (!apiKey) {
    const localRes = composeTslLocally(reqData);
    return attachContributorCookie(NextResponse.json(localRes), cookieToSet);
  }

  const modelName = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash-lite';

  try {
    const ai = new GoogleGenAI({ apiKey });

    // Ultra-compact JSON prompt to keep token consumption around 250-450 tokens
    const compactPayload = {
      dialect: reqData.dialect ?? 'tsl_natural',
      outputLanguage: reqData.outputLanguage,
      glosses: reqData.glosses.map((g) => ({
        term: g.term,
        tone: g.nmm.toneTag,
        browRaise: g.nmm.browRaise,
        browFurrow: g.nmm.browFurrow,
        headShake: g.nmm.headShake,
        smile: g.nmm.smile,
        topSynonyms: g.topSynonyms?.slice(0, 3).map((s) => s.term),
      })),
    };

    const systemInstruction = [
      '你是台灣手語（TSL）口語翻譯助手。',
      '輸入為使用者比出的台灣手語詞彙序列（含中文、英文、數字，並優先採用最高票社群詞義）與非手控臉部表情（挑眉=是非疑問、皺眉=WH疑問/嚴肅、搖頭=否定、微笑=親切）。',
      '請依台灣手語語法（主題優先、時間在前、方向性動詞、非手控語氣）組成最自然道地的台灣口語繁體中文（中英數之間加半形空格）與對應英文。',
      '若 outputLanguage=en，sentence 放英文；若 bilingual，sentence 放「繁中\\n英文」；若 zh-TW，sentence 放繁體中文。',
      '回應簡潔明確，勿杜撰未提供的事實。',
    ].join('\n');

    const response = await ai.models.generateContent({
      model: modelName,
      contents: JSON.stringify(compactPayload),
      config: {
        systemInstruction,
        temperature: 0.35,
        maxOutputTokens: 260,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            sentence: { type: Type.STRING },
            englishSentence: { type: Type.STRING },
            grammarNote: { type: Type.STRING },
            alternatives: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['sentence', 'englishSentence', 'grammarNote', 'alternatives'],
        },
      },
    });

    const rawText = response.text?.trim();
    if (!rawText) {
      throw new Error('Empty Gemini response');
    }

    const json = JSON.parse(rawText) as {
      sentence: string;
      englishSentence: string;
      grammarNote: string;
      alternatives: string[];
    };

    const usage = response.usageMetadata;
    const result: ComposeResponse = {
      sentence: json.sentence,
      englishSentence: json.englishSentence,
      grammarNote: json.grammarNote,
      alternatives: Array.isArray(json.alternatives) ? json.alternatives.slice(0, 3) : [],
      engine: 'gemini_cloud',
      modelName,
      tokenUsage: {
        inputTokens: usage?.promptTokenCount ?? 0,
        outputTokens: usage?.candidatesTokenCount ?? 0,
        totalTokens: usage?.totalTokenCount ?? 0,
      },
    };

    return attachContributorCookie(NextResponse.json(result), cookieToSet);
  } catch {
    const fallback = composeTslLocally(reqData);
    fallback.grammarNote = `${fallback.grammarNote}（雲端 AI 暫時無法連線，已自動切換 0 token 本地規則引擎）`;
    return attachContributorCookie(NextResponse.json(fallback), cookieToSet);
  }
}

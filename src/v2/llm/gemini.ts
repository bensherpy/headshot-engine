/**
 * Gemini Flash adapter for LLM confirmation pass.
 * Uses @google/generative-ai SDK with GEMINI_API_KEY from .env.
 */

import type { ExtraCheckResult, ProgramProfile } from '../types';
import { buildLlmPrompt, dialToThreshold, type FlaggedDimension } from './prompt-builder';

let genAI: any = null;

function getGenAI() {
  if (genAI) return genAI;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY not set. Required for LLM confirmation pass.');
  const { GoogleGenerativeAI } = require('@google/generative-ai');
  genAI = new GoogleGenerativeAI(apiKey);
  return genAI;
}

interface GeminiFlashResult {
  confirmations: Record<string, boolean>;
  /** Per evaluated dimension: model confidence 0–1 that the issue is real (same contract as Claude). */
  confidence: Record<string, number>;
  auxiliaryConfidence: { document_photo: number; shoulders: number };
  synopsis: string;
  durationMs: number;
  error?: string;
}

/**
 * Ask Gemini to confirm/deny each flagged dimension.
 * Returns a map of dimension → boolean (true = confirmed as a real issue).
 */
export async function confirmWithGemini(
  imageBuffer: Buffer,
  flaggedDimensions: FlaggedDimension[],
  profile: ProgramProfile,
  failedExtras: ExtraCheckResult[] = [],
): Promise<Record<string, boolean>> {
  const result = await confirmWithGeminiFlash(imageBuffer, flaggedDimensions, profile, failedExtras);
  return result.confirmations;
}

export async function confirmWithGeminiFlash(
  imageBuffer: Buffer,
  flaggedDimensions: FlaggedDimension[],
  profile: ProgramProfile,
  failedExtras: ExtraCheckResult[] = [],
): Promise<GeminiFlashResult> {
  const start = Date.now();
  const ai = getGenAI();
  const model = ai.getGenerativeModel({
    model: 'gemini-2.5-flash',
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
    },
  });

  const prompt = buildLlmPrompt(profile, flaggedDimensions, failedExtras);

  const imagePart = {
    inlineData: {
      mimeType: 'image/jpeg',
      data: imageBuffer.toString('base64'),
    },
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);

  try {
    const result = await model.generateContent({
      contents: [{ role: 'user', parts: [imagePart, { text: prompt }] }],
    }, { signal: controller.signal });

    const text = result.response.text();
    const parsed = JSON.parse(text);

    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    const confirmations: Record<string, boolean> = {};
    const confidence: Record<string, number> = {};
    for (const d of flaggedDimensions) {
      const raw = parsed[d.dimension];
      const score =
        typeof raw === 'number'
          ? clamp(raw)
          : raw === true
            ? 1.0
            : 0.0;
      const dial = profile.dimensions[d.dimension] ?? 5;
      const threshold = dialToThreshold(dial);
      confidence[d.dimension] = score;
      confirmations[d.dimension] = score >= threshold;
    }
    const auxiliaryConfidence = {
      document_photo: typeof parsed.document_photo === 'number' ? clamp(parsed.document_photo) : 0,
      shoulders: typeof parsed.shoulders === 'number' ? clamp(parsed.shoulders) : 0,
    };
    return {
      confirmations,
      confidence,
      auxiliaryConfidence,
      synopsis: typeof parsed.synopsis === 'string' ? parsed.synopsis : '',
      durationMs: Date.now() - start,
    };
  } catch (e) {
    // Timeout or parse error — conservatively confirm all (keep CV scores)
    console.warn('[gemini confirmation] Failed, keeping CV scores:', (e as Error).message);
    const fallback: Record<string, boolean> = {};
    const fallbackConf: Record<string, number> = {};
    for (const d of flaggedDimensions) {
      fallback[d.dimension] = true;
      fallbackConf[d.dimension] = 1;
    }
    return {
      confirmations: fallback,
      confidence: fallbackConf,
      auxiliaryConfidence: { document_photo: 0, shoulders: 0 },
      synopsis: '',
      durationMs: Date.now() - start,
      error: (e as Error).message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

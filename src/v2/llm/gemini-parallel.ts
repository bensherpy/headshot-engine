/**
 * Parallel Gemini confirmation — Pro + Flash simultaneously.
 * Compares the two models' assessments for calibration and validation.
 */

import type { ExtraCheckResult, ProgramProfile } from '../types';
import { buildLlmPrompt, dialToThreshold, type FlaggedDimension } from './prompt-builder';

interface ModelResult {
  model: 'pro' | 'flash';
  confirmations: Record<string, boolean>;
  confidence: Record<string, number>;
  observation: string;
  synopsis: string;
  durationMs: number;
  error?: string;
}

let genAI: any = null;

function getGenAI() {
  if (genAI) return genAI;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY not set. Required for LLM confirmation pass.');
  const { GoogleGenerativeAI } = require('@google/generative-ai');
  genAI = new GoogleGenerativeAI(apiKey);
  return genAI;
}

async function callModel(
  model: 'gemini-2.5-pro' | 'gemini-2.5-flash',
  imageBuffer: Buffer,
  flaggedDimensions: FlaggedDimension[],
  profile: ProgramProfile,
  failedExtras: ExtraCheckResult[],
): Promise<ModelResult> {
  const start = Date.now();
  const ai = getGenAI();
  const genModel = ai.getGenerativeModel({
    model,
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

  const timeoutMs = model === 'gemini-2.5-pro' ? 25000 : 12000;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const result = await genModel.generateContent({
      contents: [{ role: 'user', parts: [imagePart, { text: prompt }] }],
    }, { signal: controller.signal });

    const text = result.response.text();
    const parsed = JSON.parse(text);

    const confirmations: Record<string, boolean> = {};
    const confidence: Record<string, number> = {};

    for (const d of flaggedDimensions) {
      const raw = parsed[d.dimension];
      const score = typeof raw === 'number' ? Math.max(0, Math.min(1, raw))
        : raw === true ? 1.0 : 0.0;
      const dial = profile.dimensions[d.dimension] ?? 5;
      confidence[d.dimension] = score;
      confirmations[d.dimension] = score >= dialToThreshold(dial);
    }

    return {
      model: model === 'gemini-2.5-pro' ? 'pro' : 'flash',
      confirmations,
      confidence,
      observation: typeof parsed.observation === 'string' ? parsed.observation : '',
      synopsis: typeof parsed.synopsis === 'string' ? parsed.synopsis : '',
      durationMs: Date.now() - start,
    };
  } catch (e) {
    return {
      model: model === 'gemini-2.5-pro' ? 'pro' : 'flash',
      confirmations: {},
      confidence: {},
      observation: '',
      synopsis: '',
      durationMs: Date.now() - start,
      error: (e as Error).message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Call both Gemini Pro and Flash in parallel.
 * Returns results from both models so you can compare.
 * Falls back to CV scores if both fail.
 */
export async function confirmWithGeminiParallel(
  imageBuffer: Buffer,
  flaggedDimensions: FlaggedDimension[],
  profile: ProgramProfile,
  failedExtras: ExtraCheckResult[] = [],
): Promise<{
  pro: Record<string, boolean>;
  flash: Record<string, boolean>;
  proConfidence: Record<string, number>;
  flashConfidence: Record<string, number>;
  proObservation: string;
  flashObservation: string;
  proSynopsis: string;
  flashSynopsis: string;
  models: ModelResult[];
  consensusConfirmations: Record<string, boolean>;
}> {
  // Call both in parallel
  const [proResult, flashResult] = await Promise.all([
    callModel('gemini-2.5-pro', imageBuffer, flaggedDimensions, profile, failedExtras),
    callModel('gemini-2.5-flash', imageBuffer, flaggedDimensions, profile, failedExtras),
  ]);

  // Consensus: both must agree true to confirm an issue (AND logic).
  // This prevents false positives — if one model clears it, we don't flag it.
  // Only when one model fully errors do we fall back to the surviving model.
  const consensusConfirmations: Record<string, boolean> = {};
  for (const d of flaggedDimensions) {
    const proVal = proResult.confirmations[d.dimension];
    const flashVal = flashResult.confirmations[d.dimension];

    if (proResult.error && flashResult.error) {
      // Both failed — fall back to CV score (conservative: true)
      consensusConfirmations[d.dimension] = true;
    } else if (proResult.error) {
      // Pro failed — use Flash alone
      consensusConfirmations[d.dimension] = flashVal ?? true;
    } else if (flashResult.error) {
      // Flash failed — use Pro alone
      consensusConfirmations[d.dimension] = proVal ?? true;
    } else {
      // Both succeeded — only confirm if BOTH agree it's a real issue
      consensusConfirmations[d.dimension] = proVal === true && flashVal === true;
    }
  }

  return {
    pro: proResult.error ? {} : proResult.confirmations,
    flash: flashResult.error ? {} : flashResult.confirmations,
    proConfidence: proResult.error ? {} : proResult.confidence,
    flashConfidence: flashResult.error ? {} : flashResult.confidence,
    proObservation: proResult.observation,
    flashObservation: flashResult.observation,
    proSynopsis: proResult.synopsis,
    flashSynopsis: flashResult.synopsis,
    models: [proResult, flashResult],
    consensusConfirmations,
  };
}

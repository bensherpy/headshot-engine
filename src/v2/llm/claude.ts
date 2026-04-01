/**
 * Claude Sonnet adapter for LLM confirmation pass.
 * Uses Anthropic SDK with ANTHROPIC_API_KEY from .env.
 */

import type { ExtraCheckResult, ProgramProfile } from '../types';
import { buildLlmPrompt, dialToThreshold, type FlaggedDimension } from './prompt-builder';

interface ModelResult {
  model: 'sonnet';
  confirmations: Record<string, boolean>;
  synopsis: string;
  durationMs: number;
  error?: string;
}

let anthropic: any = null;

function parseJsonObject(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fenced?.[1]) {
      return JSON.parse(fenced[1].trim()) as Record<string, unknown>;
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error('Claude response was not valid JSON');
  }
}

function getAnthropic() {
  if (anthropic) return anthropic;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set. Required for Claude confirmation pass.');
  const { Anthropic } = require('@anthropic-ai/sdk');
  anthropic = new Anthropic({ apiKey });
  return anthropic;
}

export async function confirmWithClaude(
  imageBuffer: Buffer,
  flaggedDimensions: FlaggedDimension[],
  profile: ProgramProfile,
  failedExtras: ExtraCheckResult[] = [],
): Promise<{
  confirmations: Record<string, boolean>;
  confidence: Record<string, number>;
  /** Always parsed when JSON succeeds; 0 if keys missing. */
  auxiliaryConfidence: { document_photo: number; shoulders: number };
  observation: string;
  synopsis: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  durationMs: number;
  error?: string;
}> {
  const start = Date.now();
  const client = getAnthropic();
  const prompt = buildLlmPrompt(profile, flaggedDimensions, failedExtras);
  const base64Image = imageBuffer.toString('base64');

  try {
    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 700,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/jpeg', data: base64Image },
            },
            { type: 'text', text: prompt },
          ],
        },
      ],
    });

    const text = response.content[0].type === 'text' ? response.content[0].text : '';
    const parsed = parseJsonObject(text);

    const confirmations: Record<string, boolean> = {};
    const confidence: Record<string, number> = {};

    const clamp = (n: number) => Math.max(0, Math.min(1, n));

    for (const d of flaggedDimensions) {
      const raw = parsed[d.dimension];
      // Accept number (0–1) or legacy boolean
      const score = typeof raw === 'number' ? clamp(raw)
        : raw === true ? 1.0 : 0.0;
      const dial = profile.dimensions[d.dimension] ?? 5;
      const threshold = dialToThreshold(dial);
      confidence[d.dimension] = score;
      confirmations[d.dimension] = score >= threshold;
    }

    const auxiliaryConfidence: { document_photo: number; shoulders: number } = {
      document_photo: typeof parsed.document_photo === 'number' ? clamp(parsed.document_photo) : 0,
      shoulders: typeof parsed.shoulders === 'number' ? clamp(parsed.shoulders) : 0,
    };

    return {
      confirmations,
      confidence,
      auxiliaryConfidence,
      observation: typeof parsed.observation === 'string' ? parsed.observation : '',
      synopsis: typeof parsed.synopsis === 'string' ? parsed.synopsis : '',
      usage: {
        inputTokens:
          typeof (response as { usage?: { input_tokens?: unknown } }).usage?.input_tokens === 'number'
            ? ((response as { usage: { input_tokens: number } }).usage.input_tokens)
            : undefined,
        outputTokens:
          typeof (response as { usage?: { output_tokens?: unknown } }).usage?.output_tokens === 'number'
            ? ((response as { usage: { output_tokens: number } }).usage.output_tokens)
            : undefined,
      },
      durationMs: Date.now() - start,
    };
  } catch (e) {
    return {
      confirmations: {},
      confidence: {},
      auxiliaryConfidence: { document_photo: 0, shoulders: 0 },
      observation: '',
      synopsis: '',
      durationMs: Date.now() - start,
      error: (e as Error).message,
    };
  }
}

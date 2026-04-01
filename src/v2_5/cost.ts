/**
 * Rough USD estimates for demo telemetry. Override with env vars if pricing changes.
 * Defaults are conservative placeholders — adjust CLAUDE_* env vars for accurate demos.
 */

import type { TokenCostTelemetry } from './types';

const DEFAULT_MODEL = 'claude-sonnet-4-6';

function numEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Estimate cost from Anthropic token usage (Messages API).
 * Env:
 * - CLAUDE_USD_PER_1M_INPUT (default 3)
 * - CLAUDE_USD_PER_1M_OUTPUT (default 15)
 */
export function estimateClaudeSonnetCost(usage: {
  inputTokens?: number;
  outputTokens?: number;
}): TokenCostTelemetry | undefined {
  const inputTokens = typeof usage.inputTokens === 'number' ? usage.inputTokens : 0;
  const outputTokens = typeof usage.outputTokens === 'number' ? usage.outputTokens : 0;
  if (inputTokens <= 0 && outputTokens <= 0) return undefined;

  const inPer1m = numEnv('CLAUDE_USD_PER_1M_INPUT', 3);
  const outPer1m = numEnv('CLAUDE_USD_PER_1M_OUTPUT', 15);

  const estimatedUsdInput = (inputTokens / 1_000_000) * inPer1m;
  const estimatedUsdOutput = (outputTokens / 1_000_000) * outPer1m;

  return {
    provider: 'claude',
    model: process.env.CLAUDE_PRICING_MODEL?.trim() || DEFAULT_MODEL,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    estimatedUsdInput,
    estimatedUsdOutput,
    estimatedUsdTotal: estimatedUsdInput + estimatedUsdOutput,
  };
}

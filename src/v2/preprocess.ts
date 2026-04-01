/**
 * Image preprocessing: EXIF orientation (upright pixels), then clamp resolution to reduce latency.
 * Self-contained copy from v1 headshotAssessmentPreprocess.ts.
 */

const DEFAULT_MAX_LONG_EDGE = 1600;
const JPEG_QUALITY = 80;

let sharpModule: typeof import('sharp') | null = null;
export function getSharp(): typeof import('sharp') {
  if (sharpModule) return sharpModule;
  try {
    sharpModule = require('sharp') as typeof import('sharp');
    return sharpModule;
  } catch {
    throw new Error('sharp is required for headshot assessment. Install with: npm install sharp');
  }
}

function getMaxLongEdge(): number {
  const raw = process.env.HEADSHOT_ASSESS_MAX_LONG_EDGE;
  if (raw == null || raw === '') return DEFAULT_MAX_LONG_EDGE;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 100) return DEFAULT_MAX_LONG_EDGE;
  return Math.min(4096, Math.max(100, n));
}

export interface PreprocessResult {
  buffer: Buffer;
  width: number;
  height: number;
  scaleFactor: number;
  originalWidth: number;
  originalHeight: number;
}

export async function preprocess(inputBuffer: Buffer): Promise<PreprocessResult> {
  const Sharp = getSharp();
  // Apply EXIF Orientation so pixels are upright before Vision/LLM (sideways file ≠ sideways subject).
  const meta = await Sharp(inputBuffer).rotate().metadata();
  const originalWidth = meta.width ?? 1;
  const originalHeight = meta.height ?? 1;
  const maxLong = getMaxLongEdge();
  const longEdge = Math.max(originalWidth, originalHeight);

  if (longEdge <= maxLong) {
    const out = await Sharp(inputBuffer).rotate().jpeg({ quality: JPEG_QUALITY }).toBuffer();
    const m = await Sharp(out).metadata();
    return {
      buffer: out,
      width: m.width ?? originalWidth,
      height: m.height ?? originalHeight,
      scaleFactor: 1,
      originalWidth,
      originalHeight,
    };
  }

  const scale = maxLong / longEdge;
  const out = await Sharp(inputBuffer)
    .rotate()
    .resize(Math.round(originalWidth * scale), Math.round(originalHeight * scale), {
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: JPEG_QUALITY })
    .toBuffer();

  const outMeta = await Sharp(out).metadata();
  const width = outMeta.width ?? Math.round(originalWidth * scale);
  const height = outMeta.height ?? Math.round(originalHeight * scale);

  return {
    buffer: out,
    width,
    height,
    scaleFactor: Math.max(width, height) / longEdge,
    originalWidth,
    originalHeight,
  };
}

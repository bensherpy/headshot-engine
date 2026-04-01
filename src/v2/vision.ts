/**
 * Google Vision API wrapper for face detection and label detection.
 * Self-contained; no imports from v1 POC.
 */

import { ImageAnnotatorClient } from '@google-cloud/vision';
import type { NormalizedBbox, VisionFaceResult, VisionLandmark } from './types';

function getQuotaProjectId(): string {
  return (
    process.env.GOOGLE_CLOUD_QUOTA_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GCP_PROJECT ||
    'sherpa-documents-api'
  );
}

let client: InstanceType<typeof ImageAnnotatorClient> | null = null;
function getClient(): InstanceType<typeof ImageAnnotatorClient> {
  if (client) return client;
  const quotaProjectId = getQuotaProjectId();
  client = new ImageAnnotatorClient({ projectId: quotaProjectId, quotaProjectId });
  return client;
}

const GLASSES_LABEL_PATTERNS = /^(eyewear|glasses|sunglasses|spectacles|optical)$/i;

function verticesToNormalizedBbox(
  vertices: Array<{ x?: number; y?: number }>,
  imgW: number,
  imgH: number,
): NormalizedBbox {
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  for (const v of vertices) {
    const x = v.x ?? 0;
    const y = v.y ?? 0;
    xMin = Math.min(xMin, x);
    yMin = Math.min(yMin, y);
    xMax = Math.max(xMax, x);
    yMax = Math.max(yMax, y);
  }
  return {
    xMin: xMin / imgW,
    yMin: yMin / imgH,
    xMax: xMax / imgW,
    yMax: yMax / imgH,
  };
}

/**
 * Run face detection + label detection (for glasses) in parallel.
 * Returns structured result with normalized bbox, landmarks, pose, and glasses flag.
 */
export async function detectFaces(
  imageBuffer: Buffer,
  imgW: number,
  imgH: number,
): Promise<VisionFaceResult> {
  const c = getClient();
  const content = imageBuffer.toString('base64');

  const [faceResult, labelResult] = await Promise.all([
    c.faceDetection({ image: { content } }),
    c.labelDetection({ image: { content } }),
  ]);

  const faceAnnotations = (faceResult[0] as any).faceAnnotations ?? [];
  const labels = (labelResult[0] as any).labelAnnotations ?? [];

  const glassesDetected = labels.some(
    (l: any) => GLASSES_LABEL_PATTERNS.test(l.description ?? ''),
  );

  if (faceAnnotations.length === 0) {
    return { faceCount: 0, primaryFace: null, glassesDetected };
  }

  const face = faceAnnotations[0];
  const vertices = face.boundingPoly?.vertices ?? face.fdBoundingPoly?.vertices ?? [];
  if (vertices.length === 0) {
    return { faceCount: faceAnnotations.length, primaryFace: null, glassesDetected };
  }

  const bbox = verticesToNormalizedBbox(vertices, imgW, imgH);

  const landmarks: VisionLandmark[] = (face.landmarks ?? [])
    .filter((lm: any) => lm.type != null && lm.position?.x != null && lm.position?.y != null)
    .map((lm: any) => ({
      type: lm.type as number,
      position: { x: lm.position.x as number, y: lm.position.y as number },
    }));

  return {
    faceCount: faceAnnotations.length,
    primaryFace: {
      bbox,
      landmarks,
      rollDeg: face.rollAngle ?? 0,
      yawDeg: face.panAngle ?? 0,
      pitchDeg: face.tiltAngle ?? 0,
      detectionConfidence: face.detectionConfidence ?? 0,
    },
    glassesDetected,
  };
}

/**
 * Pose dimension: head turn, roll, eyes open, expression.
 * Uses Vision API face annotations and landmarks.
 */

import type { AssessmentContext, DimensionResult, VisionLandmark } from '../types';

// Vision API landmark type constants
const LANDMARK_LEFT_EYE_TOP = 17;
const LANDMARK_LEFT_EYE_BOTTOM = 19;
const LANDMARK_RIGHT_EYE_TOP = 21;
const LANDMARK_RIGHT_EYE_BOTTOM = 23;
const LANDMARK_MOUTH_LEFT = 48;
const LANDMARK_MOUTH_RIGHT = 54;
const LANDMARK_UPPER_LIP_TOP = 61;
const LANDMARK_LOWER_LIP_BOTTOM = 64;

function eyesOpenScore(landmarks: VisionLandmark[]): number {
  const byType = new Map<number, number>();
  for (const lm of landmarks) {
    if (lm.position?.y != null) byType.set(lm.type, lm.position.y);
  }
  const leftTop = byType.get(LANDMARK_LEFT_EYE_TOP);
  const leftBottom = byType.get(LANDMARK_LEFT_EYE_BOTTOM);
  const rightTop = byType.get(LANDMARK_RIGHT_EYE_TOP);
  const rightBottom = byType.get(LANDMARK_RIGHT_EYE_BOTTOM);
  const hasLeft = leftTop != null && leftBottom != null;
  const hasRight = rightTop != null && rightBottom != null;
  if (!hasLeft && !hasRight) return 1; // Assume open if no data
  const leftOpen = hasLeft ? Math.abs(leftBottom! - leftTop!) : 0;
  const rightOpen = hasRight ? Math.abs(rightBottom! - rightTop!) : 0;
  const avg = hasLeft && hasRight ? (leftOpen + rightOpen) / 2 : hasLeft ? leftOpen : rightOpen;
  return Math.min(1, Math.max(0, avg / 12));
}

function mouthOpenRatio(landmarks: VisionLandmark[]): number {
  const byType = new Map<number, { x: number; y: number }>();
  for (const lm of landmarks) {
    if (lm.position) byType.set(lm.type, lm.position);
  }
  const mouthLeft = byType.get(LANDMARK_MOUTH_LEFT);
  const mouthRight = byType.get(LANDMARK_MOUTH_RIGHT);
  const upperLip = byType.get(LANDMARK_UPPER_LIP_TOP);
  const lowerLip = byType.get(LANDMARK_LOWER_LIP_BOTTOM);
  if (!mouthLeft || !mouthRight) return 0;
  const width = Math.abs(mouthRight.x - mouthLeft.x) || 1;
  const vertical = upperLip && lowerLip ? Math.abs(lowerLip.y - upperLip.y) : 0;
  return vertical / width;
}

function mapToScore(x: number, points: { x: number; y: number }[]): number {
  if (x <= points[0].x) return Math.max(0, Math.min(100, points[0].y));
  if (x >= points[points.length - 1].x) return Math.max(0, Math.min(100, points[points.length - 1].y));
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    if (x >= a.x && x <= b.x) {
      const t = b.x - a.x > 0 ? (x - a.x) / (b.x - a.x) : 0;
      return Math.max(0, Math.min(100, a.y + t * (b.y - a.y)));
    }
  }
  return Math.max(0, Math.min(100, points[points.length - 1].y));
}

// Head turn angle → score (degrees)
const TURN_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 20 },
  { x: 18, y: 50 }, { x: 30, y: 80 }, { x: 45, y: 100 },
];

// Roll angle → score
const ROLL_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 3, y: 5 }, { x: 8, y: 25 },
  { x: 15, y: 60 }, { x: 25, y: 90 }, { x: 35, y: 100 },
];

// Eyes closed → score (inverted: 1 = open/good, 0 = closed/bad)
const EYES_BREAKPOINTS = [
  { x: 0, y: 100 }, { x: 0.15, y: 80 }, { x: 0.25, y: 50 },
  { x: 0.40, y: 25 }, { x: 0.60, y: 10 }, { x: 1.0, y: 0 },
];

// Mouth open ratio → score
const MOUTH_BREAKPOINTS = [
  { x: 0, y: 0 }, { x: 0.1, y: 5 }, { x: 0.2, y: 20 },
  { x: 0.35, y: 50 }, { x: 0.5, y: 75 }, { x: 0.8, y: 100 },
];

export function assessPose(ctx: AssessmentContext): DimensionResult {
  const { landmarks, visionFace } = ctx;
  const face = visionFace.primaryFace;

  const yawAbs = Math.abs(face?.yawDeg ?? 0);
  const pitchAbs = Math.abs(face?.pitchDeg ?? 0);
  const rollAbs = Math.abs(face?.rollDeg ?? 0);
  const turnAngle = Math.max(yawAbs, pitchAbs);

  const turnScore = mapToScore(turnAngle, TURN_BREAKPOINTS);
  const rollScore = mapToScore(rollAbs, ROLL_BREAKPOINTS);

  const eyeOpen = eyesOpenScore(landmarks);
  const eyeScore = mapToScore(eyeOpen, EYES_BREAKPOINTS);

  const mouthRatio = mouthOpenRatio(landmarks);
  const mouthScore = mapToScore(mouthRatio, MOUTH_BREAKPOINTS);

  // Weighted combination
  const rawScore = turnScore * 0.35 + rollScore * 0.15 + eyeScore * 0.30 + mouthScore * 0.20;

  let evidence: string;
  // Only surface issues when the final weighted rawScore is itself above the noise floor
  const issues: string[] = [];
  if (rawScore > 35) {
    if (turnScore > 55) issues.push(`head turned ${Math.round(turnAngle)}°`);
    if (rollScore > 55) issues.push(`head tilted ${Math.round(rollAbs)}°`);
    if (eyeScore > 55) issues.push('eyes may be partially closed');
    if (mouthScore > 55) issues.push('mouth appears open');
  }

  if (issues.length === 0) evidence = 'Good pose: facing camera with neutral expression.';
  else evidence = `Pose issue: ${issues.join(', ')}. Please look directly at the camera with a neutral expression.`;

  return {
    dimension: 'pose',
    rawScore: Math.round(rawScore * 10) / 10,
    severity: 'pass',
    evidence,
    metrics: {
      yawDeg: Math.round((face?.yawDeg ?? 0) * 10) / 10,
      pitchDeg: Math.round((face?.pitchDeg ?? 0) * 10) / 10,
      rollDeg: Math.round((face?.rollDeg ?? 0) * 10) / 10,
      eyesOpenScore: Math.round(eyeOpen * 100) / 100,
      mouthOpenRatio: Math.round(mouthRatio * 100) / 100,
      turnScore: Math.round(turnScore * 10) / 10,
      rollScore: Math.round(rollScore * 10) / 10,
      eyeScore: Math.round(eyeScore * 10) / 10,
      mouthScore: Math.round(mouthScore * 10) / 10,
    },
  };
}

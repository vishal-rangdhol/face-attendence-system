import { FacialLandmarks } from "../types";

/**
 * Standard ArcFace / MobileFaceNet canonical reference landmarks for 112x112 input.
 * Ordered: [Left Eye, Right Eye, Nose Base, Mouth Left, Mouth Right].
 */
export const CANONICAL_5_POINTS: [number, number][] = [
  [38.2946, 51.6963],
  [73.5318, 51.6963],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.3655],
];

export interface SimilarityTransform {
  // Forward parameters: dst = R * s * src + t
  scale: number;
  rotation: number;
  tx: number;
  ty: number;
  // Inverse parameters for backward mapping: src = invR * (1/s) * (dst - t)
  invA: number;
  invB: number;
  invTx: number;
  invTy: number;
}

/**
 * Validates the geometric sanity and biological ordering of detected facial landmarks.
 */
export function validateLandmarksSanity(landmarks?: FacialLandmarks): {
  isValid: boolean;
  reason?: string;
} {
  if (!landmarks) {
    return { isValid: false, reason: "No facial landmarks provided." };
  }

  const { leftEye, rightEye, noseBase, mouthLeft, mouthRight } = landmarks;

  if (!leftEye || !rightEye || !noseBase || !mouthLeft || !mouthRight) {
    return { isValid: false, reason: "Missing required facial landmark points." };
  }

  // 1. Horizontal ordering: Left eye must be on the left of right eye in image space
  if (leftEye.x >= rightEye.x) {
    return { isValid: false, reason: "Eye coordinates are inverted or head is severely tilted." };
  }

  // 2. Inter-ocular distance: Must have minimum physical separation
  const eyeDx = rightEye.x - leftEye.x;
  const eyeDy = rightEye.y - leftEye.y;
  const interOcularDist = Math.hypot(eyeDx, eyeDy);
  if (interOcularDist < 15.0) {
    return { isValid: false, reason: "Face is too small or far away for precise landmark alignment." };
  }

  // 3. Vertical ordering: Nose must be below eyes; mouth must be below nose
  const avgEyeY = (leftEye.y + rightEye.y) / 2.0;
  if (noseBase.y <= avgEyeY) {
    return { isValid: false, reason: "Nose position is abnormal relative to eye level." };
  }

  const avgMouthY = (mouthLeft.y + mouthRight.y) / 2.0;
  if (avgMouthY <= noseBase.y) {
    return { isValid: false, reason: "Mouth position is abnormal relative to nose position." };
  }

  // 4. Mouth horizontal ordering: Left mouth corner must be left of right mouth corner
  if (mouthLeft.x >= mouthRight.x) {
    return { isValid: false, reason: "Mouth landmark positions are inverted." };
  }

  return { isValid: true };
}

/**
 * Computes the optimal 2D similarity transform (scaling, rotation, translation)
 * that maps source 5-point landmarks to the canonical 112x112 reference landmarks.
 *
 * Uses the closed-form least-squares Umeyama alignment formulation.
 */
export function computeSimilarityTransform(
  srcPoints: [number, number][],
  dstPoints = CANONICAL_5_POINTS
): SimilarityTransform {
  const n = srcPoints.length;
  let mx = 0, my = 0, ux = 0, uy = 0;
  for (let i = 0; i < n; i++) {
    mx += srcPoints[i][0]; my += srcPoints[i][1];
    ux += dstPoints[i][0]; uy += dstPoints[i][1];
  }
  mx /= n; my /= n; ux /= n; uy /= n;

  let numA = 0, numB = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const dx = srcPoints[i][0] - mx;
    const dy = srcPoints[i][1] - my;
    const rx = dstPoints[i][0] - ux;
    const ry = dstPoints[i][1] - uy;

    numA += dx * rx + dy * ry;
    numB += dx * ry - dy * rx;
    den += dx * dx + dy * dy;
  }

  if (den === 0) {
    throw new Error("Collinear or degenerate landmark points cannot form a valid similarity transform.");
  }

  const a = numA / den;
  const b = numB / den;
  const scale = Math.hypot(a, b);
  const rotation = Math.atan2(b, a);
  const tx = ux - (a * mx - b * my);
  const ty = uy - (b * mx + a * my);

  const det = a * a + b * b;
  const invA = a / det;
  const invB = -b / det;
  const invTx = (-a * tx - b * ty) / det;
  const invTy = (b * tx - a * ty) / det;

  return { scale, rotation, tx, ty, invA, invB, invTx, invTy };
}

/**
 * Warps an uncompressed image buffer into a canonical 112x112 Float32 tensor
 * using 5-point landmark similarity alignment and backward bilinear interpolation.
 *
 * Output: Float32Array of length 112 * 112 * 3, normalized to [-1, 1].
 */
export function alignFace5Points(
  rgbaData: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  landmarks: FacialLandmarks
): Float32Array {
  const sanity = validateLandmarksSanity(landmarks);
  if (!sanity.isValid) {
    throw new Error(`Facial alignment failed: ${sanity.reason}`);
  }

  const srcPoints: [number, number][] = [
    [landmarks.leftEye.x, landmarks.leftEye.y],
    [landmarks.rightEye.x, landmarks.rightEye.y],
    [landmarks.noseBase.x, landmarks.noseBase.y],
    [landmarks.mouthLeft.x, landmarks.mouthLeft.y],
    [landmarks.mouthRight.x, landmarks.mouthRight.y],
  ];

  const transform = computeSimilarityTransform(srcPoints, CANONICAL_5_POINTS);

  const targetWidth = 112;
  const targetHeight = 112;
  const outputTensor = new Float32Array(targetWidth * targetHeight * 3);
  let outIdx = 0;

  for (let v = 0; v < targetHeight; v++) {
    for (let u = 0; u < targetWidth; u++) {
      // Map canonical grid pixel (u, v) back to source image coordinate (srcX, srcY)
      const srcX = transform.invA * u - transform.invB * v + transform.invTx;
      const srcY = transform.invB * u + transform.invA * v + transform.invTy;

      // Clamp coordinates to image boundaries
      const clampedX = Math.max(0, Math.min(srcWidth - 1, srcX));
      const clampedY = Math.max(0, Math.min(srcHeight - 1, srcY));

      const x0 = Math.floor(clampedX);
      const y0 = Math.floor(clampedY);
      const x1 = Math.min(srcWidth - 1, x0 + 1);
      const y1 = Math.min(srcHeight - 1, y0 + 1);

      const wx = clampedX - x0;
      const wy = clampedY - y0;

      const row0 = y0 * srcWidth;
      const row1 = y1 * srcWidth;
      const idx00 = (row0 + x0) * 4;
      const idx10 = (row0 + x1) * 4;
      const idx01 = (row1 + x0) * 4;
      const idx11 = (row1 + x1) * 4;

      for (let c = 0; c < 3; c++) {
        const val =
          (1 - wx) * (1 - wy) * rgbaData[idx00 + c] +
          wx * (1 - wy) * rgbaData[idx10 + c] +
          (1 - wx) * wy * rgbaData[idx01 + c] +
          wx * wy * rgbaData[idx11 + c];

        // MobileFaceNet normalization formula: (pixel - 127.5) / 128.0
        outputTensor[outIdx++] = (val - 127.5) / 128.0;
      }
    }
  }

  return outputTensor;
}

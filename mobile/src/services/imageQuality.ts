import { ImageQualityMetrics } from "../types";

/**
 * Internal configurable thresholds for Image Quality Assessment (IQA).
 * These thresholds are calibrated against actual mobile front-camera frames.
 */
export const IQA_CONFIG = {
  // Discrete Laplacian variance threshold for motion blur detection.
  // Sharp facial portraits typically score > 80; blurry captures score < 35.
  // Set to 45.0 to reliably eliminate blurry frames without rejecting natural soft-focus.
  MIN_SHARPNESS: 45.0,

  // Mean luminance limits [0..255]
  MIN_LUMINANCE: 35.0,  // Rejects severely underexposed/dark faces
  MAX_LUMINANCE: 225.0, // Rejects severely overexposed/washed-out faces

  // Specular reflection / glare limit: percentage of pixels with luminance > 250
  MAX_GLARE_RATIO: 0.15,
};

/**
 * Evaluates the sharpness and illumination quality of an uncompressed RGBA pixel buffer.
 *
 * @param rgbaData Uncompressed Uint8Array containing RGBA pixel values
 * @param width Image width in pixels
 * @param height Image height in pixels
 * @returns ImageQualityMetrics with quality flags and potential reject reasons
 */
export function assessImageQuality(
  rgbaData: Uint8Array,
  width: number,
  height: number
): ImageQualityMetrics {
  const numPixels = width * height;
  if (numPixels <= 0 || rgbaData.length < numPixels * 4) {
    return {
      sharpness: 0,
      meanLuminance: 0,
      glareRatio: 1.0,
      isSharp: false,
      isWellLit: false,
      isValid: false,
      rejectReason: "Invalid image dimensions or buffer size.",
    };
  }

  // 1. Compute luminance plane and illumination statistics
  const luminance = new Float32Array(numPixels);
  let totalLuminance = 0;
  let glarePixels = 0;

  for (let i = 0, p = 0; i < rgbaData.length; i += 4, p++) {
    const r = rgbaData[i];
    const g = rgbaData[i + 1];
    const b = rgbaData[i + 2];
    // Standard Rec. 601 perceptual luminance
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    luminance[p] = lum;
    totalLuminance += lum;
    if (lum > 250) {
      glarePixels++;
    }
  }

  const meanLuminance = totalLuminance / numPixels;
  const glareRatio = glarePixels / numPixels;

  // 2. Compute Sharpness via Discrete Laplacian Operator Variance
  // Kernel: [0, 1, 0; 1, -4, 1; 0, 1, 0]
  let laplacianSum = 0;
  let laplacianSumSq = 0;
  let edgeCount = 0;

  for (let y = 1; y < height - 1; y++) {
    const rowOffset = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = rowOffset + x;
      const l =
        luminance[idx - 1] +
        luminance[idx + 1] +
        luminance[idx - width] +
        luminance[idx + width] -
        4 * luminance[idx];

      laplacianSum += l;
      laplacianSumSq += l * l;
      edgeCount++;
    }
  }

  let sharpness = 0;
  if (edgeCount > 0) {
    const meanLaplacian = laplacianSum / edgeCount;
    sharpness = Math.max(0, laplacianSumSq / edgeCount - meanLaplacian * meanLaplacian);
  }

  // 3. Validation Rules
  const isWellLit =
    meanLuminance >= IQA_CONFIG.MIN_LUMINANCE &&
    meanLuminance <= IQA_CONFIG.MAX_LUMINANCE &&
    glareRatio <= IQA_CONFIG.MAX_GLARE_RATIO;
  const isSharp = sharpness >= IQA_CONFIG.MIN_SHARPNESS;

  let isValid = true;
  let rejectReason: string | undefined = undefined;

  // Illumination & exposure are prioritized because blur cannot be reliably measured in darkness or glare
  if (meanLuminance < IQA_CONFIG.MIN_LUMINANCE) {
    isValid = false;
    rejectReason = "Lighting is too dark. Move to a well-lit area.";
  } else if (meanLuminance > IQA_CONFIG.MAX_LUMINANCE) {
    isValid = false;
    rejectReason = "Lighting is too bright or washed out. Avoid direct glare.";
  } else if (glareRatio > IQA_CONFIG.MAX_GLARE_RATIO) {
    isValid = false;
    rejectReason = "Excessive glare on face or glasses. Tilt slightly away from direct reflections.";
  } else if (!isSharp) {
    isValid = false;
    rejectReason = "Image is blurry or unstable. Hold the camera steady and look directly at the screen.";
  }

  return {
    sharpness: Number(sharpness.toFixed(2)),
    meanLuminance: Number(meanLuminance.toFixed(2)),
    glareRatio: Number(glareRatio.toFixed(4)),
    isSharp,
    isWellLit,
    isValid,
    rejectReason,
  };
}

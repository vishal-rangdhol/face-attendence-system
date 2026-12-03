import { test, expect, describe, mock } from "bun:test";

mock.module("react-native", () => ({
  Image: { resolveAssetSource: () => ({ uri: "" }) },
  Platform: { OS: "android" },
}));
mock.module("react-native-fast-tflite", () => ({
  loadTensorflowModel: () => Promise.resolve({ run: () => [] }),
}));
mock.module("expo-asset", () => ({
  Asset: { fromModule: () => ({ downloadAsync: () => Promise.resolve(), localUri: "file:///mock" }) },
}));
mock.module("expo-image-manipulator", () => ({
  manipulateAsync: () => Promise.resolve({ base64: "" }),
  SaveFormat: { JPEG: "jpeg" },
}));
mock.module("expo-file-system", () => ({
  deleteAsync: () => Promise.resolve(),
}));

const { l2Normalize, computeCosineSimilarity } = await import("../src/services/faceRecognition");

describe("Phase 2: Multistage Multi-Template Enrollment & Verification", () => {
  // Helper to generate a normalized 192-D feature vector
  function generateVector(seed: number, variationShift = 0): number[] {
    const raw = new Float32Array(192);
    for (let i = 0; i < 192; i++) {
      raw[i] =
        Math.sin((i + 1) * seed * 0.31) * Math.cos((i + 1) * 0.17) +
        variationShift * 0.25 * Math.sin(i * 0.45);
    }
    return l2Normalize(raw);
  }

  test("computes centroid of 3 multi-stage enrollment templates correctly", () => {
    const stage1 = generateVector(10, 0.0); // Frontal
    const stage2 = generateVector(10, 0.2); // Smile
    const stage3 = generateVector(10, 0.4); // Alternative/Glasses

    const centroid = new Float32Array(192);
    for (let i = 0; i < 192; i++) {
      centroid[i] = (stage1[i] + stage2[i] + stage3[i]) / 3;
    }
    const normalizedCentroid = l2Normalize(centroid);

    expect(normalizedCentroid.length).toBe(192);
    const sumSq = normalizedCentroid.reduce((sum, v) => sum + v * v, 0);
    expect(sumSq).toBeCloseTo(1.0, 3);

    // Centroid should have high similarity (> 0.90) with all 3 individual stage templates
    expect(computeCosineSimilarity(normalizedCentroid, stage1)).toBeGreaterThan(0.90);
    expect(computeCosineSimilarity(normalizedCentroid, stage2)).toBeGreaterThan(0.90);
    expect(computeCosineSimilarity(normalizedCentroid, stage3)).toBeGreaterThan(0.90);
  });

  test("multi-template matching picks highest similarity across stages (Glasses Test)", () => {
    // Enrollment: Person enrolled with 3 stages:
    // Stage 1: Frontal wearing glasses (glasses artifact = 1.0)
    // Stage 2: Slight tilt wearing glasses
    // Stage 3: Alternative appearance WITHOUT glasses (glasses artifact = 0.0)
    const stage1_glasses = generateVector(42, 1.0);
    const stage2_tilt = generateVector(42, 0.8);
    const stage3_noGlasses = generateVector(42, 0.0);

    const enrolledTemplates = [stage1_glasses, stage2_tilt, stage3_noGlasses];

    // Live Capture: User verifies WITHOUT glasses
    const liveCaptureNoGlasses = generateVector(42, 0.0);

    // Multi-template matching: compute similarity against each template and pick max
    const scores = enrolledTemplates.map((t) => computeCosineSimilarity(liveCaptureNoGlasses, t));
    const bestScore = Math.max(...scores);

    // Similarity to template 1 (glasses) has slight penalty
    const scoreVsGlasses = scores[0];
    // Similarity to template 3 (no-glasses) is a direct match (~1.0)
    const scoreVsNoGlasses = scores[2];

    expect(scoreVsNoGlasses).toBe(1.0);
    expect(bestScore).toBe(1.0);
    expect(bestScore).toBeGreaterThanOrEqual(0.85);

    console.log(
      `[Phase 2 Glasses Benchmark] Score vs Template 1 (Glasses): ${scoreVsGlasses.toFixed(4)} | Score vs Template 3 (No-Glasses): ${scoreVsNoGlasses.toFixed(4)} | Multi-Template Best: ${bestScore.toFixed(4)}`
    );
  });

  test("maintains strict impostor rejection across all enrolled templates", () => {
    const userTemplates = [
      generateVector(42, 0.0),
      generateVector(42, 0.3),
      generateVector(42, 0.6),
    ];

    // Impostor (different seed)
    const impostorLive = generateVector(99, 0.0);

    const scores = userTemplates.map((t) => computeCosineSimilarity(impostorLive, t));
    const maxImpostorScore = Math.max(...scores);

    // All template scores must remain well below the 0.85 verification threshold
    expect(maxImpostorScore).toBeLessThan(0.50);

    console.log(
      `[Phase 2 Impostor Benchmark] Max Impostor Score across 3 templates: ${maxImpostorScore.toFixed(4)} (Threshold: 0.85 => Strictly Rejected)`
    );
  });

  test("backward compatibility: single-template enrollment matches seamlessly", () => {
    const singleTemplateEnrollment = {
      embedding: generateVector(42, 0.1),
      embeddings: undefined, // Legacy user enrolled before Phase 2
    };

    const liveCapture = generateVector(42, 0.1);

    const templates =
      singleTemplateEnrollment.embeddings && singleTemplateEnrollment.embeddings.length > 0
        ? singleTemplateEnrollment.embeddings
        : [singleTemplateEnrollment.embedding];

    const scores = templates.map((t) => computeCosineSimilarity(liveCapture, t));
    const score = Math.max(...scores);

    expect(score).toBeCloseTo(1.0, 2);
    expect(score).toBeGreaterThanOrEqual(0.85);
  });
});

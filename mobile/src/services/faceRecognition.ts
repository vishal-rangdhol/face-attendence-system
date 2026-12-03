import * as ImageManipulator from "expo-image-manipulator";
import { Asset } from "expo-asset";
import * as FileSystem from "expo-file-system";
import jpeg from "jpeg-js";
import { loadTensorflowModel, TfliteModel } from "react-native-fast-tflite";
import { FaceBoundingBox, FacialLandmarks } from "../types";
import { alignFace5Points, validateLandmarksSanity } from "./faceAlignment";
import { assessImageQuality } from "./imageQuality";

let cachedModel: TfliteModel | null = null;

/**
 * Loads and caches the MobileFaceNet TensorFlow Lite model.
 * Input tensor shape: [1, 112, 112, 3] (float32, normalized [-1, 1])
 * Output tensor shape: [1, 192] (float32, 192-D embedding)
 */
export async function getFaceModel(): Promise<TfliteModel> {
  if (!cachedModel) {
    let source: any = require("../../assets/models/mobilefacenet.tflite");
    try {
      const asset = Asset.fromModule(source);
      await asset.downloadAsync();
      if (asset.localUri) {
        source = { url: asset.localUri };
      }
    } catch (e) {
      console.warn("Asset.downloadAsync fallback to require:", e);
    }
    cachedModel = await loadTensorflowModel(source, []);
  }
  return cachedModel;
}

/**
 * Helper to decode base64 strings into Uint8Array across Hermes, Node, and test environments.
 */
export function decodeBase64(base64: string): Uint8Array {
  if (typeof atob === "function") {
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(base64, "base64"));
  }
  throw new Error("No base64 decoding implementation available in current runtime.");
}

/**
 * Crops around the facial region, runs Image Quality Assessment (IQA),
 * and warps the face using 5-point landmark similarity alignment into canonical 112x112 Float32 tensor.
 */
export async function preprocessFaceImage(
  imageUri: string,
  boundingBox?: FaceBoundingBox,
  imageWidth?: number,
  imageHeight?: number,
  landmarks?: FacialLandmarks
): Promise<Float32Array> {
  if (!landmarks) {
    throw new Error("Cannot generate reliable biometric embedding without facial landmarks. Capture rejected.");
  }

  const sanity = validateLandmarksSanity(landmarks);
  if (!sanity.isValid) {
    throw new Error(`Facial alignment rejected: ${sanity.reason}`);
  }

  let originX = 0;
  let originY = 0;
  let cropWidth = imageWidth || 112;
  let cropHeight = imageHeight || 112;
  let downscaleFactor = 1;

  const actions: ImageManipulator.Action[] = [];

  if (boundingBox && imageWidth && imageHeight) {
    // 35% margin padding around bounding box to guarantee full landmark context
    const pad = Math.round(Math.max(boundingBox.width, boundingBox.height) * 0.35);
    originX = Math.max(0, boundingBox.originX - pad);
    originY = Math.max(0, boundingBox.originY - pad);
    cropWidth = Math.min(imageWidth - originX, boundingBox.width + pad * 2);
    cropHeight = Math.min(imageHeight - originY, boundingBox.height + pad * 2);

    actions.push({
      crop: { originX, originY, width: cropWidth, height: cropHeight },
    });
  } else if (imageWidth && imageWidth > 640) {
    // Guard against decoding full multi-megapixel photos in JS if no bounding box crop is given
    actions.push({ resize: { width: 640 } });
  }

  // shortcut: ImageManipulator requires Base64 transfer in JS; replace with direct in-memory frame buffer when native camera C++ pipeline is implemented
  const manipResult = await ImageManipulator.manipulateAsync(
    imageUri,
    actions,
    { format: ImageManipulator.SaveFormat.JPEG, base64: true }
  );

  try {
    if (!manipResult.base64) {
      throw new Error("Face image preprocessing failed to extract facial sub-region");
    }

    const jpegBytes = decodeBase64(manipResult.base64);
    const decoded = jpeg.decode(jpegBytes, { useTArray: true });

    if (!boundingBox && imageWidth && imageWidth > 640 && decoded.width > 0) {
      downscaleFactor = decoded.width / imageWidth;
    }

    // 1. Run Image Quality Assessment on decoded face buffer
    const quality = assessImageQuality(decoded.data, decoded.width, decoded.height);
    if (!quality.isValid) {
      throw new Error(quality.rejectReason || "Image quality is insufficient for biometric verification.");
    }

    // 2. Adjust landmark coordinates relative to cropped/resized sub-image origin
    const shiftedLandmarks: FacialLandmarks = {
      leftEye: { x: (landmarks.leftEye.x - originX) * downscaleFactor, y: (landmarks.leftEye.y - originY) * downscaleFactor },
      rightEye: { x: (landmarks.rightEye.x - originX) * downscaleFactor, y: (landmarks.rightEye.y - originY) * downscaleFactor },
      noseBase: { x: (landmarks.noseBase.x - originX) * downscaleFactor, y: (landmarks.noseBase.y - originY) * downscaleFactor },
      mouthLeft: { x: (landmarks.mouthLeft.x - originX) * downscaleFactor, y: (landmarks.mouthLeft.y - originY) * downscaleFactor },
      mouthRight: { x: (landmarks.mouthRight.x - originX) * downscaleFactor, y: (landmarks.mouthRight.y - originY) * downscaleFactor },
    };

    // 3. 5-point similarity transformation & backward bilinear interpolation directly into canonical 112x112 tensor
    return alignFace5Points(decoded.data, decoded.width, decoded.height, shiftedLandmarks);
  } finally {
    if (manipResult.uri) {
      FileSystem.deleteAsync(manipResult.uri, { idempotent: true }).catch(() => {});
    }
  }
}

/**
 * Normalizes a raw feature vector to unit length (L2 norm = 1.0).
 */
export function l2Normalize(vector: Float32Array | number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    sumSq += vector[i] * vector[i];
  }
  const norm = Math.sqrt(sumSq) || 1.0;
  const normalized = new Array<number>(vector.length);
  for (let i = 0; i < vector.length; i++) {
    normalized[i] = Number((vector[i] / norm).toFixed(6));
  }
  return normalized;
}

/**
 * Computes cosine similarity between two vectors in range [-1, 1].
 */
export function computeCosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return Number((dot / denom).toFixed(4));
}

/**
 * End-to-end pipeline: Preprocess image with 5-point alignment -> Run MobileFaceNet -> L2-normalize to 192-D vector.
 */
export async function extractFaceEmbedding(
  imageUri: string,
  boundingBox?: FaceBoundingBox,
  imageWidth?: number,
  imageHeight?: number,
  landmarks?: FacialLandmarks
): Promise<number[]> {
  const model = await getFaceModel();
  const inputTensor = await preprocessFaceImage(
    imageUri,
    boundingBox,
    imageWidth,
    imageHeight,
    landmarks
  );

  const outputs = await model.run([inputTensor.buffer as ArrayBuffer]);
  if (!outputs || outputs.length === 0) {
    throw new Error("MobileFaceNet inference returned empty outputs");
  }

  const outputFloat32 = new Float32Array(outputs[0]);
  if (outputFloat32.length !== 192 && outputFloat32.length !== 128) {
    throw new Error(`Invalid embedding length: expected 192 or 128, received ${outputFloat32.length}`);
  }

  return l2Normalize(outputFloat32);
}

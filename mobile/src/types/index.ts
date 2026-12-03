export interface UserProfile {
  id: string;
  name: string;
  timezone: string;
  hasBiometrics: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface BiometricEnrollment {
  userId: string;
  embedding: number[];
  embeddings?: number[][];
  embeddingDimension: number;
  modelVersion: string;
  enrolledAt: string;
}

export interface AttendanceRecord {
  id: string;
  userId: string;
  date: string;
  serverTimestamp: string;
  status: "PRESENT";
  similarityScore: number;
  verifiedOnDevice: boolean;
}

export interface FaceBoundingBox {
  originX: number;
  originY: number;
  width: number;
  height: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface FacialLandmarks {
  leftEye: Point2D;
  rightEye: Point2D;
  noseBase: Point2D;
  mouthLeft: Point2D;
  mouthRight: Point2D;
}

export interface ImageQualityMetrics {
  sharpness: number;
  meanLuminance: number;
  glareRatio: number;
  isSharp: boolean;
  isWellLit: boolean;
  isValid: boolean;
  rejectReason?: string;
}

export type LivenessChallengeType = "blink" | "smile" | "head_turn";

export interface FaceValidationResult {
  isValid: boolean;
  reason?: string;
  imageUri?: string;
  imageWidth?: number;
  imageHeight?: number;
  isLive?: boolean;
  livenessMethod?: "blink_challenge" | "active_challenge" | "passive_gate";
  livenessChallenge?: LivenessChallengeType;
  boundingBox?: FaceBoundingBox;
  landmarks?: FacialLandmarks;
  angles?: {
    pitch: number;
    yaw: number;
    roll: number;
  };
  eyesOpen?: {
    left: number;
    right: number;
  };
  metrics?: {
    areaRatio: number;
  };
}

export type ActiveScreen = "home" | "register" | "enroll" | "verify" | "history";

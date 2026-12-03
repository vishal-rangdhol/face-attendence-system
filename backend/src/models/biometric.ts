import { z } from "zod";

export const USER_ID_REGEX = /^usr_[a-zA-Z0-9_-]+$/;

export interface EncryptedBiometricPayload {
  ciphertext: string;
  iv: string;
  tag: string;
}

export interface BiometricDocument {
  id: string;
  userId: string;
  type: "biometric";
  encryptedEmbedding?: string;
  iv?: string;
  tag?: string;
  encryptedEmbeddings?: EncryptedBiometricPayload[];
  embeddingDimension: number;
  modelVersion: string;
  consentGranted: true;
  consentTimestamp: string;
  enrolledAt: string;
}

export const EnrollBiometricsRequestSchema = z.object({
  userId: z.string().regex(USER_ID_REGEX, "Invalid user ID format"),
  embedding: z
    .array(z.number())
    .refine((arr) => arr.length === 128 || arr.length === 192, {
      message: "Embedding must contain either 128 or 192 float values",
    }),
  embeddings: z
    .array(
      z.array(z.number()).refine((arr) => arr.length === 128 || arr.length === 192, {
        message: "Each template must contain either 128 or 192 float values",
      })
    )
    .max(5)
    .optional(),
  modelVersion: z.string().optional().default("MobileFaceNet-v1"),
  consentGranted: z.literal(true, {
    errorMap: () => ({ message: "Explicit biometric consent is mandatory" }),
  }),
});

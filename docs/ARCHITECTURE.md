# Architecture & System Design Document
## Standalone Personal Face Recognition Attendance System

**Version:** 1.0.0  
**Target:** Expo SDK 54 / React Native 0.81 | Bun + Hono | Couchbase Server 7.x (`lcu-couchbase`)  

---

## 1. System Overview & Core Objectives

The Standalone Personal Face Recognition Attendance System is an independent, single-user attendance logging tool designed for mobile devices. It allows an individual to:
1. Register with their name and device timezone profile (`usr_<id>`).
2. Complete a 3-stage face enrollment using the mobile camera with 5-point landmark alignment and quality validation.
3. Pass an active liveness challenge, verify their face on-device against enrolled templates, and mark daily attendance.
4. Review their attendance history (with local offline cache fallback).

This is strictly a personal utility—there are no enterprise hierarchies, supervisor approvals, employee roles, GPS geofencing, or external authentication providers (e.g., OAuth, JWT, LDAP).

---

## 2. Security & Trust Model Analysis

### 2.1 Threat Model & Security Limitations
In this personal attendance system prototype, there are no passwords, OAuth tokens, or JWTs. The mobile client receives a `userId` upon initial registration and interacts with the backend REST APIs.

> [!WARNING]
> **Client-Side Face Verification Security Limitation**
> - Face detection, liveness challenges, and embedding matching are executed **on-device** to protect biometric privacy (avoiding the transmission or storage of raw photographs).
> - In the absence of server-side biometric verification or hardware-backed device attestation (Android Play Integrity / iOS App Attest), the client-submitted payload (`verifiedOnDevice: true`, `similarityScore`) **CANNOT be treated as cryptographic proof of identity or non-repudiation**.
> - An actor with direct network access to port `3000` could craft a `POST /api/attendance/submit` or `DELETE /api/biometrics/:userId` request directly.
> - **Design Decision:** For this personal attendance utility, on-device verification plus active liveness serve as **local integrity and accountability gates**, not an adversarial multi-tenant security boundary.

### 2.2 Biometric Data Protection & Cryptographic Boundaries
1. **Local Biometric Storage (`expo-secure-store`):**
   - **Android:** Utilizes `AndroidKeyStore` to wrap keys protecting `EncryptedSharedPreferences`.
   - **iOS:** Utilizes Apple **Keychain Services** (`kSecClassGenericPassword`). Standard `expo-secure-store` uses Keychain items rather than Secure Enclave EC keys.
   - **No Plaintext Fallback:** Embeddings (`lcu_enrolled_embedding`), profile (`lcu_user_profile`), attendance cache (`lcu_attendance_cache`), and server URL (`lcu_backend_url`) are stored in SecureStore; raw photos are temporary cache JPEGs deleted after capture/inference.
   - **Deletion:** `clearBiometrics()` deletes `lcu_enrolled_embedding` from local SecureStore alongside `DELETE /api/biometrics/:userId` on the server.
2. **Backend Biometric Encryption at Rest (AES-256-GCM):**
   - **Algorithm:** Authenticated AES-256-GCM (`backend/src/services/crypto.ts`) with a unique 96-bit random IV and 128-bit auth tag per vector.
   - **Required Secrets:** Startup fails fast in `backend/src/config.ts` if `BIOMETRIC_ENCRYPTION_KEY` (<32 chars) or `COUCHBASE_PASS` is missing from environment variables.
   - **Database Payload:** Couchbase stores only encrypted ciphertext, IV, and tag (`encryptedEmbedding`, `iv`, `tag`, and optional `encryptedEmbeddings[]`). Plaintext biometric vectors are never stored at rest.
   - **API Exposure:** The backend never returns biometric vectors over the network. `GET /api/biometrics/:userId` returns enrollment metadata only (`enrolled`, `modelVersion`, `enrolledAt`, `embeddingDimension`).
   - **Rate Limiting:** `/api/biometrics/*` enforces an in-memory sliding-window rate limiter (`10 req/min` in `backend/src/middleware/rateLimit.ts`) keyed by Bun's socket peer IP (`server.requestIP`), ignoring spoofable `x-forwarded-for` headers.

### 2.3 Server-Authoritative Integrity Boundaries
1. **Server-Generated UTC Timestamps:** The backend ignores client wall-clock timestamps and generates `serverTimestamp` in UTC (`new Date().toISOString()`).
2. **Device-Timezone Date Partitioning:** Attendance submission (`POST /api/attendance/submit`) sends the device's current IANA timezone (`Intl.DateTimeFormat().resolvedOptions().timeZone`), validated via `isValidTimeZone()`. The backend resolves `timezone || user.timezone || "UTC"` to derive the local calendar day (`YYYY-MM-DD`).
3. **Atomic Single-Entry Enforcement:** The attendance document key is deterministic: `att::<userId>::<YYYY-MM-DD>`. `couchbase.insert` rejects duplicates on Couchbase error `12009` / `4300` (HTTP `409`).
4. **Biometric Decoupling & Rollback:** `biometrics` is separate from `users` and `attendance`. Deleting biometrics preserves attendance history, and enrollment (`POST /api/biometrics/enroll`) rolls back the biometric document if updating `users.hasBiometrics` fails.

---

## 3. Technology Stack & Architecture

### 3.1 Mobile Architecture (`mobile/`)
- **Expo SDK 54 / React Native 0.81 (New Architecture):** Uses Expo Development Builds (`expo run:android` / `expo run:ios`) to host native C++/Kotlin/Swift modules.
- **Custom Native Camera Module (`mobile/modules/face-camera/`):**
  - **Android:** CameraX + Google ML Kit real-time frame analysis (`FaceCameraView.kt`, `FaceCameraModule.kt`).
  - **iOS:** AVFoundation + Apple Vision real-time landmark analysis (`FaceCameraView.swift`, `FaceCameraModule.swift`), exposing `isActive` and `facing` props and header-only `ImageIO` JPEG dimension reading.
  - Emits continuous in-memory `onFaceStatusChanged` events without saving preview frames; `takePicture()` saves a single temporary JPEG only when aligned. `expo-camera` (`useCameraPermissions`) handles runtime camera permission checks/plugin configuration.
- **Active Liveness Challenge (`mobile/src/services/liveness.ts`):**
  - During attendance verification, requires completing a randomized challenge before capture unlocks: `blink`, `smile`, or `head_turn` on Android (`blink` / `head_turn` on iOS since Apple Vision lacks a native smile classifier), resetting on face swap or sustained face loss (`>= 5` frames).
- **Still-Photo Validation, IQA & 5-Point Alignment:**
  - `FaceDetectionService` (`@react-native-ml-kit/face-detection`) enforces 1 face, pitch/yaw $\le \pm 15^\circ$, roll $\le \pm 10^\circ$, face area ratio $\ge 0.12$, eye open probability $\ge 0.5$, and anatomical 5-point landmark sanity (`leftEye`, `rightEye`, `noseBase`, `mouthLeft`, `mouthRight`).
  - `preprocessFaceImage()` (`faceRecognition.ts`) crops around the face (or downscales $>640\text{px}$ unboxed inputs) via `expo-image-manipulator`, deletes the temporary cropped JPEG in `finally`, evaluates blur/luminance/glare via `assessImageQuality()` (`MIN_SHARPNESS: 45.0`, luminance `[35.0, 225.0]`, `MAX_GLARE_RATIO: 0.15`), and applies an Umeyama similarity transform (`alignFace5Points()`) into a normalized $112 \times 112$ `[-1, 1]` `Float32Array`.
- **MobileFaceNet TFLite & Multi-Template Matching (`react-native-fast-tflite`):**
  - Bundled asset `mobile/assets/models/mobilefacenet.tflite` produces **192-D** L2-normalized embeddings (`CONFIG.MODEL.EMBEDDING_DIMENSION: 192`).
  - 3-stage enrollment (`EnrollmentScreen.tsx`: `Frontal Neutral`, `Expression / Tilt`, `Alternative / Glasses`) saves the normalized centroid plus all 3 individual templates.
  - Verification (`VerificationScreen.tsx`) computes cosine similarity against all enrolled templates (`Math.max(...scores)`) and enforces the fixed `0.85` threshold (`CONFIG.VERIFICATION_THRESHOLD`).

### 3.2 Backend Architecture (`backend/`)
- **Runtime & Router:** Bun + Hono + Zod (`RegisterUserRequestSchema`, `EnrollBiometricsRequestSchema`, `SubmitAttendanceRequestSchema`).
- **Database Client (`backend/src/db/couchbase.ts`):** Queries Couchbase's N1QL REST Query Service (`http://<host>:8093/query/service`) because the native Node-API `couchbase` SDK is incompatible with Bun. Wraps non-JSON HTTP responses cleanly and retries transient KV/bulk-get `12008` errors up to 3 attempts.

### 3.3 Database Infrastructure (`infrastructure/`)
- Reuses an existing Couchbase Server instance (`lcu-couchbase` on `localhost:8091`/`8093`) rather than running a second Docker container (`infrastructure/docker-compose.yml` documents the disabled standalone container).
- Provisioned via `infrastructure/init-couchbase.ps1` / `infrastructure/init-couchbase.sh` using env vars (`COUCHBASE_ADMIN_PASS`, `COUCHBASE_PASS`):
  - **Bucket:** `attendance_system` (256 MB quota)
  - **Scope:** `app`
  - **Collections:** `users`, `biometrics`, `attendance`
  - **RBAC User:** `attendance_backend` (scoped solely to `attendance_system` with primary indexes + secondary index `idx_att_user_time` on `(userId, serverTimestamp DESC)`).

---

## 4. Data Models (`backend/src/models/`)

### 4.1 `UserDocument` (`users` collection, key `usr::<userId>`)
```typescript
interface UserDocument {
  id: string;               // e.g. "usr_9d8f7e6a"
  type: "user";
  name: string;
  timezone: string;         // Validated IANA timezone fallback, e.g. "Asia/Kolkata"
  hasBiometrics: boolean;
  createdAt: string;        // ISO 8601 UTC
  updatedAt: string;        // ISO 8601 UTC
}
```

### 4.2 `BiometricDocument` (`biometrics` collection, key `bio::<userId>`)
```typescript
interface BiometricDocument {
  id: string;               // e.g. "bio_usr_9d8f7e6a"
  userId: string;
  type: "biometric";
  encryptedEmbedding?: string;
  iv?: string;
  tag?: string;
  encryptedEmbeddings?: Array<{ ciphertext: string; iv: string; tag: string }>;
  embeddingDimension: number; // 192 (or 128 legacy compatibility)
  modelVersion: string;       // e.g. "MobileFaceNet-v1"
  consentGranted: true;
  consentTimestamp: string;   // ISO 8601 UTC
  enrolledAt: string;         // ISO 8601 UTC
}
```

### 4.3 `AttendanceDocument` (`attendance` collection, key `att::<userId>::<YYYY-MM-DD>`)
```typescript
interface AttendanceDocument {
  id: string;               // e.g. "att::usr_9d8f7e6a::2026-11-19"
  type: "attendance";
  userId: string;
  date: string;             // "YYYY-MM-DD" in resolved device/user timezone
  serverTimestamp: string;  // Authoritative ISO 8601 UTC timestamp
  status: "PRESENT";
  similarityScore: number;  // [0..1], gated at >= 0.85
  verifiedOnDevice: boolean;
}
```

---

## 5. Repository Structure

```text
lcu_face_attendence/
├── mobile/                              # Expo SDK 54 / React Native 0.81 App
│   ├── assets/models/                   # mobilefacenet.tflite
│   ├── modules/face-camera/             # Native CameraX + ML Kit (Android) & AVFoundation + Vision (iOS)
│   ├── src/
│   │   ├── components/                  # CameraCaptureView, FaceGuideOverlay, Header, ScreenContainer
│   │   ├── config/                      # Verification thresholds, framing gates, LAN API URL
│   │   ├── screens/                     # Home, Register, Enrollment, Verification, History
│   │   ├── services/                    # faceDetection, faceAlignment, imageQuality, liveness, faceRecognition, api, storage
│   │   └── types/
│   ├── test/                            # Unit & comparative biometric tests
│   ├── app.json / metro.config.js / package.json
├── backend/                             # Bun + Hono REST API
│   ├── src/
│   │   ├── db/couchbase.ts              # N1QL REST client + 12008 retry
│   │   ├── middleware/rateLimit.ts      # Socket-IP rate limiter
│   │   ├── models/                      # TS document interfaces + Zod request schemas
│   │   ├── routes/                      # health, users, biometrics, attendance
│   │   └── services/                    # AES-256-GCM crypto, IANA timezone utilities
│   ├── test/                            # Couchbase, crypto, route & timezone tests
│   └── .env.example
├── infrastructure/                      # init-couchbase.ps1, init-couchbase.sh, README.md, docker-compose.yml (note)
├── docs/ARCHITECTURE.md
└── README.md
```

---

## 6. Implemented Milestones
- **MS1–MS6 (Core MVP):** Monorepo setup, `lcu-couchbase` bucket/scope/collection provisioning, Bun + Hono REST API, Expo SDK 54 client with ML Kit + MobileFaceNet inference, atomic daily deduplication, and offline-cached attendance history.
- **MS7 & Phase 1–2 Biometric Upgrades:** Custom `face-camera` native frame analysis module, 5-point Umeyama facial alignment, Laplacian/luminance/glare IQA gates, 3-stage multi-template enrollment (`192-D` embeddings), and active challenge-response liveness (`blink`, `smile`, `head_turn`).
- **Production Hardening:** AES-256-GCM biometric encryption at rest, fail-fast env secrets, socket-IP rate limiting, enrollment rollback on partial writes, device-timezone precedence with crash guards, iOS native pixel dimensions/prop fixes, and dead-code/dependency cleanup.

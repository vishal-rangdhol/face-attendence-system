# Personal Face Recognition Attendance System

An independent, standalone personal mobile attendance application with on-device face recognition using Google ML Kit, MobileFaceNet (TensorFlow Lite), Bun, Hono, and Couchbase Server.

## Architecture Highlights
- **Mobile Client:** Expo SDK 54 / React Native 0.81 (New Architecture).
- **On-Device Biometrics:** Google ML Kit (Android) / Apple Vision (iOS) for face detection and active liveness, MobileFaceNet for 192-D embedding extraction, and cosine similarity matching on-device. Zero raw photo transmission.
- **Backend:** Bun runtime + Hono web framework + Zod validation.
- **Database:** Couchbase Server (`lcu-couchbase`) with `users`, `biometrics`, and `attendance` collections in `attendance_system.app`.
- **Integrity:** Server-authoritative UTC timestamps, device-timezone local date calculations, and deterministic document keys (`att::<userId>::<YYYY-MM-DD>`) preventing duplicate daily submissions.

## Repository Layout
```
lcu_face_attendence/
├── mobile/             # React Native Expo SDK 54 mobile application
├── backend/            # Bun + Hono REST API server
├── infrastructure/     # Couchbase provisioning scripts
├── docs/               # Architecture and technical specifications
├── .gitignore
└── README.md
```

## Quick Start (Development)

### 1. Database Infrastructure
Ensure the existing Couchbase Server (`lcu-couchbase`) is running on `localhost:8091`/`8093`, then provision the isolated bucket and RBAC user using environment variables:
```bash
cd infrastructure
export COUCHBASE_ADMIN_PASS="your-cluster-admin-password"
export COUCHBASE_PASS="your-app-user-password"
./init-couchbase.sh   # or .\init-couchbase.ps1 on Windows
```
Couchbase Web Console is accessible at `http://localhost:8091`:
- **Bucket:** `attendance_system`
- **Scope:** `app`
- **Collections:** `users`, `biometrics`, `attendance`

### 2. Backend Service
Copy `backend/.env.example` to `backend/.env`, set `COUCHBASE_PASS` and `BIOMETRIC_ENCRYPTION_KEY`, then start:
```bash
cd backend
bun install
bun run dev
```
The REST API server will run at `http://localhost:3000`.

### 3. Mobile Application
```bash
cd mobile
bun install # or npm install
# Run on Android development build:
npx expo run:android
```

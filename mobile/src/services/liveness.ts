import { LiveFaceStatusEvent } from "face-camera";
import { LivenessChallengeType } from "../types";

export const LIVENESS_CHALLENGES: LivenessChallengeType[] = ["blink", "smile", "head_turn"];

export const LIVENESS_THRESHOLDS = {
  EYE_OPEN_MIN: 0.60,
  EYE_CLOSED_MAX: 0.40,
  SMILE_NEUTRAL_MAX: 0.50,
  SMILE_TRIGGER_MIN: 0.70,
  YAW_CENTER_MAX_DEG: 8,
  YAW_TURN_MIN_DEG: 12,
  MAX_NO_FACE_FRAMES: 5,
  CHALLENGE_TIMEOUT_MS: 20000,
};

export interface LivenessState {
  challenge: LivenessChallengeType;
  phase: "baseline" | "action" | "return" | "passed";
  passed: boolean;
  prompt: string;
  noFaceFrames: number;
  startedAt: number;
}

const INITIAL_PROMPTS: Record<LivenessChallengeType, string> = {
  blink: "Look at camera, then blink slowly",
  smile: "Look at camera, then smile",
  head_turn: "Look straight, then turn head slightly",
};

export function pickLivenessChallenge(
  rng: () => number = Math.random,
  pool: LivenessChallengeType[] = LIVENESS_CHALLENGES
): LivenessChallengeType {
  const candidates = pool.length > 0 ? pool : LIVENESS_CHALLENGES;
  const idx = Math.floor(rng() * candidates.length) % candidates.length;
  return candidates[idx];
}

export function createLivenessState(
  challenge?: LivenessChallengeType,
  now: number = Date.now(),
  pool: LivenessChallengeType[] = LIVENESS_CHALLENGES
): LivenessState {
  const selected = challenge ?? pickLivenessChallenge(Math.random, pool);
  return {
    challenge: selected,
    phase: "baseline",
    passed: false,
    prompt: INITIAL_PROMPTS[selected],
    noFaceFrames: 0,
    startedAt: now,
  };
}

/**
 * Advances the active liveness state machine from a live camera frame event.
 * Requires live physical state transitions (not static expressions/poses) and resets on face swaps.
 */
export function stepLivenessState(state: LivenessState, event: LiveFaceStatusEvent): LivenessState {
  if (event.status === "MULTIPLE_FACES" || event.faceCount > 1) {
    return {
      ...state,
      phase: "baseline",
      passed: false,
      noFaceFrames: 0,
      prompt: "Only one face allowed in frame",
    };
  }

  if (event.status === "NO_FACE" || event.faceCount === 0) {
    const noFaceFrames = state.noFaceFrames + 1;
    if (noFaceFrames >= LIVENESS_THRESHOLDS.MAX_NO_FACE_FRAMES) {
      return {
        ...state,
        phase: "baseline",
        passed: false,
        noFaceFrames,
        prompt: "Position your face inside the oval guide",
      };
    }
    return { ...state, noFaceFrames };
  }

  // Single face present: reset dropped-frame counter
  const base = state.noFaceFrames !== 0 ? { ...state, noFaceFrames: 0 } : state;
  if (base.passed) {
    return base;
  }

  if (base.challenge === "blink") {
    const left = event.eyesOpen?.left ?? 1.0;
    const right = event.eyesOpen?.right ?? 1.0;
    const bothOpen = left >= LIVENESS_THRESHOLDS.EYE_OPEN_MIN && right >= LIVENESS_THRESHOLDS.EYE_OPEN_MIN;
    const bothClosed = left < LIVENESS_THRESHOLDS.EYE_CLOSED_MAX && right < LIVENESS_THRESHOLDS.EYE_CLOSED_MAX;

    if (base.phase === "baseline") {
      return bothOpen
        ? { ...base, phase: "action", prompt: "Blink both eyes slowly" }
        : { ...base, prompt: "Open both eyes clearly" };
    }
    if (base.phase === "action") {
      return bothClosed ? { ...base, phase: "return", prompt: "Now open your eyes" } : base;
    }
    if (base.phase === "return") {
      return bothOpen ? { ...base, phase: "passed", passed: true, prompt: "✓ Blink verified!" } : base;
    }
  }

  if (base.challenge === "smile") {
    const smile = event.smilingProbability ?? 0;

    if (base.phase === "baseline") {
      return smile < LIVENESS_THRESHOLDS.SMILE_NEUTRAL_MAX
        ? { ...base, phase: "action", prompt: "Smile naturally for the camera" }
        : { ...base, prompt: "Relax expression briefly, then smile" };
    }
    if (base.phase === "action") {
      return smile >= LIVENESS_THRESHOLDS.SMILE_TRIGGER_MIN
        ? { ...base, phase: "passed", passed: true, prompt: "✓ Smile verified!" }
        : base;
    }
  }

  if (base.challenge === "head_turn") {
    const absYaw = Math.abs(event.angles.yaw);

    if (base.phase === "baseline") {
      return absYaw <= LIVENESS_THRESHOLDS.YAW_CENTER_MAX_DEG
        ? { ...base, phase: "action", prompt: "Turn head slightly left or right" }
        : { ...base, prompt: "Look straight at the camera first" };
    }
    if (base.phase === "action") {
      return absYaw >= LIVENESS_THRESHOLDS.YAW_TURN_MIN_DEG
        ? { ...base, phase: "return", prompt: "✓ Now look straight back at the camera" }
        : base;
    }
    if (base.phase === "return") {
      return absYaw <= LIVENESS_THRESHOLDS.YAW_CENTER_MAX_DEG
        ? { ...base, phase: "passed", passed: true, prompt: "✓ Head turn verified!" }
        : base;
    }
  }

  return base;
}

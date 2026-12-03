import { test, expect, describe, mock } from "bun:test";

mock.module("face-camera", () => ({
  FaceCameraView: () => null,
}));

const {
  createLivenessState,
  stepLivenessState,
  pickLivenessChallenge,
} = await import("../src/services/liveness");

function makeEvent(overrides: Partial<any> = {}) {
  return {
    status: "ALIGNED",
    faceCount: 1,
    angles: { pitch: 0, yaw: 0, roll: 0 },
    eyesOpen: { left: 0.9, right: 0.9 },
    smilingProbability: 0.1,
    areaRatio: 0.25,
    ...overrides,
  };
}

describe("Active Challenge-Response Liveness (PAD)", () => {
  test("pickLivenessChallenge selects across blink, smile, and head_turn", () => {
    expect(pickLivenessChallenge(() => 0.0)).toBe("blink");
    expect(pickLivenessChallenge(() => 0.4)).toBe("smile");
    expect(pickLivenessChallenge(() => 0.9)).toBe("head_turn");
  });

  test("pickLivenessChallenge and createLivenessState honor restricted platform pools", () => {
    const iosPool = ["blink", "head_turn"] as const;
    expect(pickLivenessChallenge(() => 0.0, [...iosPool])).toBe("blink");
    expect(pickLivenessChallenge(() => 0.5, [...iosPool])).toBe("head_turn");
    expect(pickLivenessChallenge(() => 0.99, [...iosPool])).toBe("head_turn");
    const state = createLivenessState(undefined, 1000, [...iosPool]);
    expect(["blink", "head_turn"]).toContain(state.challenge);
  });

  test("blink challenge requires open -> closed -> open transition", () => {
    let state = createLivenessState("blink", 1000);

    // 1. Static closed-eye photo stays blocked at baseline
    state = stepLivenessState(state, makeEvent({ eyesOpen: { left: 0.1, right: 0.1 } }));
    expect(state.phase).toBe("baseline");
    expect(state.passed).toBe(false);

    // 2. Open eyes clears baseline -> waiting for blink
    state = stepLivenessState(state, makeEvent({ eyesOpen: { left: 0.9, right: 0.85 } }));
    expect(state.phase).toBe("action");
    expect(state.passed).toBe(false);

    // 3. Static open-eye photo stays blocked in action
    state = stepLivenessState(state, makeEvent({ eyesOpen: { left: 0.85, right: 0.88 } }));
    expect(state.phase).toBe("action");
    expect(state.passed).toBe(false);

    // 4. Blink (both eyes closed) -> return phase
    state = stepLivenessState(state, makeEvent({ eyesOpen: { left: 0.12, right: 0.15 } }));
    expect(state.phase).toBe("return");
    expect(state.passed).toBe(false);

    // 5. Eyes reopen -> passed
    state = stepLivenessState(state, makeEvent({ eyesOpen: { left: 0.88, right: 0.91 } }));
    expect(state.phase).toBe("passed");
    expect(state.passed).toBe(true);
  });

  test("smile challenge rejects pre-smiling static portrait and passes neutral -> smile", () => {
    let state = createLivenessState("smile", 1000);

    // Static smiling photo starting >= 0.70 must stay blocked at baseline
    state = stepLivenessState(state, makeEvent({ smilingProbability: 0.92 }));
    expect(state.phase).toBe("baseline");
    expect(state.passed).toBe(false);

    // Neutral expression clears baseline
    state = stepLivenessState(state, makeEvent({ smilingProbability: 0.15 }));
    expect(state.phase).toBe("action");
    expect(state.passed).toBe(false);

    // Deliberate smile >= 0.70 passes
    state = stepLivenessState(state, makeEvent({ smilingProbability: 0.82 }));
    expect(state.phase).toBe("passed");
    expect(state.passed).toBe(true);
  });

  test("head_turn challenge requires centered -> yaw >= 12 -> centered transition", () => {
    let state = createLivenessState("head_turn", 1000);

    // Static tilted photo stays blocked at baseline
    state = stepLivenessState(state, makeEvent({ status: "INVALID_ANGLES", angles: { pitch: 0, yaw: 18, roll: 0 } }));
    expect(state.phase).toBe("baseline");
    expect(state.passed).toBe(false);

    // Centered baseline
    state = stepLivenessState(state, makeEvent({ angles: { pitch: 0, yaw: 2, roll: 0 } }));
    expect(state.phase).toBe("action");

    // Turn head (even if status becomes INVALID_ANGLES above 15 deg)
    state = stepLivenessState(state, makeEvent({ status: "INVALID_ANGLES", angles: { pitch: 0, yaw: -16, roll: 0 } }));
    expect(state.phase).toBe("return");
    expect(state.passed).toBe(false);

    // Return head straight
    state = stepLivenessState(state, makeEvent({ status: "ALIGNED", angles: { pitch: 0, yaw: 1, roll: 0 } }));
    expect(state.phase).toBe("passed");
    expect(state.passed).toBe(true);
  });

  test("anti-swap guard tolerates brief 1-frame drop but resets on 5 no-face frames or multiple faces", () => {
    let state = createLivenessState("blink", 1000);
    state = stepLivenessState(state, makeEvent());
    state = stepLivenessState(state, makeEvent({ eyesOpen: { left: 0.1, right: 0.1 } }));
    state = stepLivenessState(state, makeEvent({ eyesOpen: { left: 0.9, right: 0.9 } }));
    expect(state.passed).toBe(true);

    // 1 single dropped frame does not wipe liveness
    state = stepLivenessState(state, makeEvent({ status: "NO_FACE", faceCount: 0 }));
    expect(state.passed).toBe(true);

    // Face returns -> counter resets
    state = stepLivenessState(state, makeEvent());
    expect(state.noFaceFrames).toBe(0);
    expect(state.passed).toBe(true);

    // 5 consecutive NO_FACE frames reset liveness (blocks photo swap after passing)
    for (let i = 0; i < 5; i++) {
      state = stepLivenessState(state, makeEvent({ status: "NO_FACE", faceCount: 0 }));
    }
    expect(state.passed).toBe(false);
    expect(state.phase).toBe("baseline");

    // Multiple faces reset immediately
    state = createLivenessState("smile", 1000);
    state = stepLivenessState(state, makeEvent({ smilingProbability: 0.1 }));
    state = stepLivenessState(state, makeEvent({ smilingProbability: 0.85 }));
    expect(state.passed).toBe(true);

    state = stepLivenessState(state, makeEvent({ status: "MULTIPLE_FACES", faceCount: 2 }));
    expect(state.passed).toBe(false);
    expect(state.phase).toBe("baseline");
  });
});

import React, { useState, useRef, useEffect } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Image,
  Alert,
  ActivityIndicator,
  BackHandler,
} from "react-native";
import { Header } from "../components/Header";
import { CameraCaptureView } from "../components/CameraCaptureView";
import { UserProfile, FaceValidationResult } from "../types";
import { CONFIG } from "../config";
import { storageService } from "../services/storage";
import { api } from "../services/api";
import { extractFaceEmbedding, l2Normalize } from "../services/faceRecognition";
import * as FileSystem from "expo-file-system";

interface EnrollmentScreenProps {
  user: UserProfile | null;
  onBack: () => void;
  onEnrollmentComplete?: () => void;
}

interface EnrollmentStage {
  id: number;
  label: string;
  shortDesc: string;
  hint: string;
}

const ENROLLMENT_STAGES: EnrollmentStage[] = [
  {
    id: 0,
    label: "Frontal Neutral",
    shortDesc: "Look straight at the camera",
    hint: "Keep a natural, neutral expression with direct lighting.",
  },
  {
    id: 1,
    label: "Expression / Tilt",
    shortDesc: "Natural smile or slight tilt",
    hint: "Show a slight smile or turn your head slightly (5-10°).",
  },
  {
    id: 2,
    label: "Alternative / Glasses",
    shortDesc: "Alternative lighting or glasses",
    hint: "If you wear glasses, capture with/without glasses, or under different lighting.",
  },
];

export const EnrollmentScreen: React.FC<EnrollmentScreenProps> = ({
  user,
  onBack,
  onEnrollmentComplete,
}) => {
  const [consentGranted, setConsentGranted] = useState<boolean>(false);
  const [activeStage, setActiveStage] = useState<number | null>(null);
  const [capturedStages, setCapturedStages] = useState<(FaceValidationResult | null)[]>([
    null,
    null,
    null,
  ]);
  const [isEnrolling, setIsEnrolling] = useState<boolean>(false);

  const capturedStagesRef = useRef<(FaceValidationResult | null)[]>(capturedStages);
  const isEnrollingRef = useRef<boolean>(isEnrolling);

  useEffect(() => {
    capturedStagesRef.current = capturedStages;
  }, [capturedStages]);

  useEffect(() => {
    isEnrollingRef.current = isEnrolling;
  }, [isEnrolling]);

  const deleteTempImage = (uri?: string | null) => {
    if (uri && (uri.startsWith("file://") || uri.startsWith("/"))) {
      FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
    }
  };

  // Cleanup abandoned temporary enrollment images when EnrollmentScreen unmounts
  useEffect(() => {
    return () => {
      if (!isEnrollingRef.current) {
        capturedStagesRef.current.forEach((capture) => {
          if (capture?.imageUri) {
            deleteTempImage(capture.imageUri);
          }
        });
      }
    };
  }, []);

  // Handle Android hardware back navigation to dismiss active camera or back out
  useEffect(() => {
    const onBackPress = () => {
      if (activeStage !== null) {
        setActiveStage(null);
        return true;
      }
      return false;
    };

    const subscription = BackHandler.addEventListener("hardwareBackPress", onBackPress);
    return () => subscription.remove();
  }, [activeStage]);

  const completedCount = capturedStages.filter(Boolean).length;
  const allStagesCompleted = completedCount === ENROLLMENT_STAGES.length;

  const handleStartStage = (stageIndex: number) => {
    if (!consentGranted) {
      Alert.alert("Consent Required", "Please review and accept the biometric consent agreement first.");
      return;
    }
    setActiveStage(stageIndex);
  };

  const handleValidatedCapture = (result: FaceValidationResult) => {
    if (activeStage === null) return;

    const previousCapture = capturedStages[activeStage];
    if (previousCapture?.imageUri) {
      deleteTempImage(previousCapture.imageUri);
    }

    const updated = [...capturedStages];
    updated[activeStage] = result;
    setCapturedStages(updated);
    setActiveStage(null);
  };

  const handleConfirmEnrollment = async () => {
    if (!user) {
      Alert.alert("Error", "No user profile found.");
      return;
    }
    if (!allStagesCompleted) {
      Alert.alert("Incomplete", "Please complete all 3 enrollment stages before confirming.");
      return;
    }
    if (!consentGranted) {
      Alert.alert("Consent Required", "Please review and accept the biometric consent agreement before enrolling.");
      return;
    }

    setIsEnrolling(true);
    try {
      // 1. Generate 192-D embeddings for all 3 aligned facial captures
      const extractedEmbeddings: number[][] = [];
      for (let i = 0; i < capturedStages.length; i++) {
        const capture = capturedStages[i]!;
        if (!capture.imageUri) {
          throw new Error(`Stage ${i + 1} image is missing. Please retake.`);
        }
        const emb = await extractFaceEmbedding(
          capture.imageUri,
          capture.boundingBox,
          capture.imageWidth,
          capture.imageHeight,
          capture.landmarks
        );
        extractedEmbeddings.push(emb);
      }

      // 2. Compute normalized centroid embedding (average across all stages)
      const centroid = new Float32Array(extractedEmbeddings[0].length);
      for (const emb of extractedEmbeddings) {
        for (let j = 0; j < emb.length; j++) {
          centroid[j] += emb[j];
        }
      }
      for (let j = 0; j < centroid.length; j++) {
        centroid[j] /= extractedEmbeddings.length;
      }
      const primaryEmbedding = l2Normalize(centroid);

      // 3. Persist multi-template dataset in local secure storage
      const enrollmentData = {
        userId: user.id,
        embedding: primaryEmbedding,
        embeddings: extractedEmbeddings,
        embeddingDimension: primaryEmbedding.length,
        modelVersion: CONFIG.MODEL.MODEL_VERSION,
        enrolledAt: new Date().toISOString(),
      };
      await storageService.saveEnrolledEmbedding(enrollmentData);

      // 4. Sync multi-template dataset to backend Couchbase database
      let backendSynced = false;
      try {
        await api.enrollBiometrics(user.id, primaryEmbedding, true, extractedEmbeddings);
        backendSynced = true;
      } catch (err: any) {
        console.warn("Backend biometric sync failed:", err.message);
      }

      // 5. Update local user profile
      const updatedUser = { ...user, hasBiometrics: true };
      await storageService.saveUserProfile(updatedUser);

      // Clean up temporary image files
      capturedStages.forEach((c) => deleteTempImage(c?.imageUri));

      Alert.alert(
        "Multistage Enrollment Successful",
        backendSynced
          ? `All 3 face templates (${primaryEmbedding.length}-D vectors) have been securely aligned and synced with the backend.`
          : `All 3 face templates (${primaryEmbedding.length}-D vectors) have been saved locally for high-precision matching.`,
        [
          {
            text: "Proceed",
            onPress: () => {
              if (onEnrollmentComplete) onEnrollmentComplete();
              else onBack();
            },
          },
        ]
      );
    } catch (err: any) {
      Alert.alert("Enrollment Failed", err.message || "Failed to generate face embeddings.");
    } finally {
      setIsEnrolling(false);
    }
  };

  if (!user) {
    return (
      <View style={styles.container}>
        <Header title="Face Enrollment" subtitle="No user registered" />
        <View style={styles.card}>
          <Text style={styles.cardText}>
            You must register a profile first before enrolling face biometrics.
          </Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={onBack}>
            <Text style={styles.primaryBtnText}>Back to Home</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // Camera Fullscreen Modal/View for Active Stage
  if (activeStage !== null) {
    const stage = ENROLLMENT_STAGES[activeStage];
    return (
      <CameraCaptureView
        mode="enrollment"
        instructionTitle={`Stage ${stage.id + 1}/3: ${stage.label}`}
        onCancel={() => setActiveStage(null)}
        onValidatedCapture={handleValidatedCapture}
      />
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.scrollContent}>
      <Header
        title="Face Enrollment"
        subtitle={`Enrolling: ${user.name} (${user.id})`}
      />

      {/* Step 1: Explicit Consent Banner */}
      <View style={styles.card}>
        <Text style={styles.sectionHeader}>Multistage Biometric Enrollment</Text>
        <Text style={styles.consentText}>
          To achieve production accuracy across variations (glasses, expressions, lighting), we capture 3 quick angles to generate multi-template biometrics.
        </Text>
        <View style={styles.privacyBullet}>
          <Text style={styles.bulletDot}>✓</Text>
          <Text style={styles.bulletText}>All 3 captures are processed and matched 100% on-device.</Text>
        </View>
        <View style={styles.privacyBullet}>
          <Text style={styles.bulletDot}>✓</Text>
          <Text style={styles.bulletText}>No raw photographs are uploaded to the backend or saved permanently.</Text>
        </View>

        <TouchableOpacity
          style={[styles.consentCheckRow, consentGranted && styles.consentCheckActive]}
          onPress={() => setConsentGranted((prev) => !prev)}
        >
          <View style={[styles.checkbox, consentGranted && styles.checkboxChecked]}>
            {consentGranted && <Text style={styles.checkmark}>✓</Text>}
          </View>
          <Text style={styles.consentCheckLabel}>
            I give explicit consent to enroll my multistage face biometrics.
          </Text>
        </TouchableOpacity>
      </View>

      {/* Step 2: 3-Stage Capture Cards */}
      <View style={styles.card}>
        <View style={styles.progressHeader}>
          <Text style={styles.sectionHeader}>Enrollment Stages</Text>
          <View style={styles.progressPill}>
            <Text style={styles.progressPillText}>{completedCount} of 3 Ready</Text>
          </View>
        </View>

        <View style={styles.stagesList}>
          {ENROLLMENT_STAGES.map((stage) => {
            const capture = capturedStages[stage.id];
            const isDone = !!capture;

            return (
              <View key={stage.id} style={[styles.stageCard, isDone && styles.stageCardDone]}>
                <View style={styles.stageTopRow}>
                  <View style={[styles.stageBadge, isDone && styles.stageBadgeDone]}>
                    <Text style={styles.stageBadgeText}>{isDone ? "✓" : `${stage.id + 1}`}</Text>
                  </View>
                  <View style={styles.stageInfo}>
                    <Text style={styles.stageTitle}>{stage.label}</Text>
                    <Text style={styles.stageDesc}>{stage.shortDesc}</Text>
                  </View>
                  <TouchableOpacity
                    style={[
                      styles.stageActionBtn,
                      isDone ? styles.stageRetakeBtn : styles.stageCaptureBtn,
                      !consentGranted && styles.disabledBtn,
                    ]}
                    disabled={!consentGranted}
                    onPress={() => handleStartStage(stage.id)}
                  >
                    <Text style={isDone ? styles.stageRetakeBtnText : styles.stageCaptureBtnText}>
                      {isDone ? "Retake" : "Capture"}
                    </Text>
                  </TouchableOpacity>
                </View>

                {isDone && capture.imageUri && (
                  <View style={styles.stagePreviewContainer}>
                    <Image source={{ uri: capture.imageUri }} style={styles.stageThumbnail} />
                    <View style={styles.stageDetails}>
                      <Text style={styles.stageMetricText}>
                        Yaw: {capture.angles?.yaw}° • Pitch: {capture.angles?.pitch}°
                      </Text>
                      <Text style={styles.stageMetricStatus}>✓ Aligned & Quality Checked</Text>
                    </View>
                  </View>
                )}

                <Text style={styles.stageHint}>Tip: {stage.hint}</Text>
              </View>
            );
          })}
        </View>

        <TouchableOpacity
          style={[styles.primaryBtn, (!allStagesCompleted || isEnrolling) && styles.disabledBtn]}
          onPress={handleConfirmEnrollment}
          disabled={!allStagesCompleted || isEnrolling}
        >
          {isEnrolling ? (
            <ActivityIndicator color="#FFFFFF" size="small" />
          ) : (
            <Text style={styles.primaryBtnText}>
              {allStagesCompleted
                ? "Confirm & Save (3 Templates)"
                : `Complete All Stages (${completedCount}/3)`}
            </Text>
          )}
        </TouchableOpacity>
      </View>

      <TouchableOpacity
        style={styles.backLink}
        onPress={() => {
          capturedStages.forEach((c) => deleteTempImage(c?.imageUri));
          onBack();
        }}
      >
        <Text style={styles.backLinkText}>← Back to Home</Text>
      </TouchableOpacity>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 40,
  },
  card: {
    backgroundColor: "#1E293B",
    borderRadius: 14,
    padding: 20,
    borderWidth: 1,
    borderColor: "#334155",
    marginBottom: 16,
  },
  cardText: {
    color: "#94A3B8",
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 16,
  },
  sectionHeader: {
    fontSize: 16,
    fontWeight: "700",
    color: "#F8FAFC",
  },
  consentText: {
    color: "#CBD5E1",
    fontSize: 13,
    lineHeight: 19,
    marginTop: 8,
    marginBottom: 14,
  },
  privacyBullet: {
    flexDirection: "row",
    alignItems: "flex-start",
    marginBottom: 8,
  },
  bulletDot: {
    color: "#38BDF8",
    fontWeight: "700",
    marginRight: 8,
    fontSize: 14,
  },
  bulletText: {
    color: "#94A3B8",
    fontSize: 13,
    flex: 1,
    lineHeight: 18,
  },
  consentCheckRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#0F172A",
    padding: 12,
    borderRadius: 8,
    marginTop: 12,
    borderWidth: 1,
    borderColor: "#334155",
  },
  consentCheckActive: {
    borderColor: "#38BDF8",
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: "#64748B",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 10,
  },
  checkboxChecked: {
    backgroundColor: "#2563EB",
    borderColor: "#2563EB",
  },
  checkmark: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
  },
  consentCheckLabel: {
    color: "#E2E8F0",
    fontSize: 13,
    fontWeight: "500",
    flex: 1,
  },
  progressHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  progressPill: {
    backgroundColor: "#0F172A",
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#38BDF8",
  },
  progressPillText: {
    color: "#38BDF8",
    fontSize: 12,
    fontWeight: "600",
  },
  stagesList: {
    gap: 12,
    marginBottom: 20,
  },
  stageCard: {
    backgroundColor: "#0F172A",
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: "#334155",
  },
  stageCardDone: {
    borderColor: "#166534",
    backgroundColor: "#061F17",
  },
  stageTopRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  stageBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "#334155",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 10,
  },
  stageBadgeDone: {
    backgroundColor: "#16A34A",
  },
  stageBadgeText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700",
  },
  stageInfo: {
    flex: 1,
  },
  stageTitle: {
    color: "#F8FAFC",
    fontSize: 14,
    fontWeight: "600",
  },
  stageDesc: {
    color: "#94A3B8",
    fontSize: 12,
  },
  stageActionBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  stageCaptureBtn: {
    backgroundColor: "#2563EB",
  },
  stageCaptureBtnText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "600",
  },
  stageRetakeBtn: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: "#475569",
  },
  stageRetakeBtnText: {
    color: "#94A3B8",
    fontSize: 12,
  },
  stagePreviewContainer: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 10,
    padding: 8,
    backgroundColor: "#0B1528",
    borderRadius: 8,
  },
  stageThumbnail: {
    width: 50,
    height: 50,
    borderRadius: 6,
    marginRight: 10,
    backgroundColor: "#1E293B",
  },
  stageDetails: {
    flex: 1,
  },
  stageMetricText: {
    color: "#94A3B8",
    fontSize: 11,
    fontFamily: "monospace",
  },
  stageMetricStatus: {
    color: "#4ADE80",
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
  },
  stageHint: {
    color: "#64748B",
    fontSize: 11,
    marginTop: 8,
    fontStyle: "italic",
  },
  primaryBtn: {
    backgroundColor: "#2563EB",
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: "center",
  },
  disabledBtn: {
    backgroundColor: "#334155",
    opacity: 0.6,
  },
  primaryBtnText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "600",
  },
  backLink: {
    alignItems: "center",
    paddingVertical: 12,
  },
  backLinkText: {
    color: "#64748B",
    fontSize: 14,
  },
});

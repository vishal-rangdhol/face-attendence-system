import { z } from "zod";
import { USER_ID_REGEX } from "./biometric";
import { isValidTimeZone } from "../services/time";

export interface AttendanceDocument {
  id: string; // att::<userId>::<YYYY-MM-DD>
  type: "attendance";
  userId: string;
  date: string;
  serverTimestamp: string; // Authoritative UTC timestamp
  status: "PRESENT";
  similarityScore: number;
  verifiedOnDevice: boolean; // Client integrity flag (Note: Not cryptographic proof)
}

export const SubmitAttendanceRequestSchema = z.object({
  userId: z.string().regex(USER_ID_REGEX, "Invalid user ID format"),
  similarityScore: z.number().min(0).max(1),
  verifiedOnDevice: z.boolean(),
  timezone: z
    .string()
    .optional()
    .refine((tz) => tz === undefined || isValidTimeZone(tz), "Invalid IANA timezone identifier"),
});

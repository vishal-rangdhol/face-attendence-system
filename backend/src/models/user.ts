import { z } from "zod";
import { isValidTimeZone } from "../services/time";

export interface UserDocument {
  id: string;
  type: "user";
  name: string;
  timezone: string;
  hasBiometrics: boolean;
  createdAt: string;
  updatedAt: string;
}

export const RegisterUserRequestSchema = z.object({
  name: z.string().trim().min(1, "Name cannot be empty").max(100),
  timezone: z
    .string()
    .optional()
    .default("UTC")
    .refine(isValidTimeZone, "Invalid IANA timezone identifier"),
});

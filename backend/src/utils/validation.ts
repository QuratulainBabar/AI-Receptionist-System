import { z } from "zod";

export const signupSchema = z.object({
  fullName: z.string().trim().min(2, "Full name must be at least 2 characters").max(100),
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  /** Public sign-up never accepts admin roles. */
  role: z.enum(["patient", "doctor"]),
});

export const verifySignupOtpSchema = z.object({
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit verification code"),
});

export const resendSignupOtpSchema = z.object({
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
});

export const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
  password: z.string().min(1, "Password is required"),
});

export const verifyLoginOtpSchema = z.object({
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit verification code"),
});

export const resendLoginOtpSchema = z.object({
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(20, "Reset token is required"),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(8, "Password must be at least 8 characters").max(128),
});

const manageSessionToken = z.string().trim().min(20, "Manage session token is required");

export const appointmentManageRequestOtpSchema = z.object({
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
});

export const appointmentManageVerifyOtpSchema = z.object({
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit verification code"),
});

export const appointmentManageResendOtpSchema = z.object({
  email: z.string().trim().email("Enter a valid email").transform((v) => v.toLowerCase()),
});

export const appointmentManageSessionSchema = z.object({
  sessionToken: manageSessionToken,
});

export const appointmentManageSlotsSchema = z.object({
  sessionToken: manageSessionToken,
  appointmentId: z.string().trim().min(1).optional(),
});

export const appointmentManageRescheduleSchema = z.object({
  sessionToken: manageSessionToken,
  appointmentId: z.string().trim().min(1, "appointmentId is required"),
  slotId: z.string().trim().min(1, "slotId is required"),
  confirmed: z.literal(true, {
    errorMap: () => ({ message: "confirmed must be true after the patient explicitly agrees" }),
  }),
});

export const appointmentManageCancelSchema = z.object({
  sessionToken: manageSessionToken,
  appointmentId: z.string().trim().min(1, "appointmentId is required"),
  confirmed: z.literal(true, {
    errorMap: () => ({ message: "confirmed must be true after the patient explicitly agrees" }),
  }),
});

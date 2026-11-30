import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { Role } from "@prisma/client";
import { env } from "../config/env.js";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import { createRawToken, hashToken } from "./auth.helpers.js";
import { sendEmail } from "./mailer.service.js";

const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 30;
const MAX_ISSUE_PER_WINDOW = 5;
const ISSUE_WINDOW_MS = 15 * 60 * 1000;

function hashOtp(code: string) {
  return createHmac("sha256", env.JWT_SECRET).update(`appointment-manage-otp:${code}`).digest("hex");
}

function hashesMatch(stored: string, candidate: string) {
  const a = Buffer.from(stored);
  const b = Buffer.from(candidate);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function generateOtpCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function otpTtlSeconds() {
  return env.APPOINTMENT_MANAGE_OTP_TTL_SECONDS;
}

function sessionTtlSeconds() {
  return env.APPOINTMENT_MANAGE_SESSION_TTL_SECONDS;
}

async function sendManageOtpEmail(input: {
  to: string;
  fullName: string;
  code: string;
  expiresInSeconds: number;
}) {
  const minutes = Math.max(1, Math.round(input.expiresInSeconds / 60));
  const safeName = escapeHtml(input.fullName.trim() || "there");
  const subject = "Your appointment change verification code";
  const text = [
    `Hi ${input.fullName.trim() || "there"},`,
    "",
    `Your verification code to manage an appointment is ${input.code}.`,
    `It expires in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    "",
    "If you did not request this, you can ignore this email.",
  ].join("\n");
  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;max-width:520px">
      <p>Hi ${safeName},</p>
      <p>Use this code to verify before cancelling or rescheduling an appointment:</p>
      <p style="font-size:28px;font-weight:700;letter-spacing:0.2em;margin:20px 0">${escapeHtml(input.code)}</p>
      <p style="color:#64748b;font-size:14px">This code expires in ${minutes} minute${minutes === 1 ? "" : "s"}.</p>
      <p style="color:#64748b;font-size:14px">If you did not request this, you can ignore this email.</p>
    </div>
  `.trim();

  const result = await sendEmail({ to: input.to, subject, text, html });
  if (!result.ok) {
    throw new AppError(
      503,
      "Unable to send verification email. Check SMTP configuration and try again.",
      { reason: result.error },
    );
  }
}

async function findPatientByEmail(email: string) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.role !== Role.PATIENT || !user.isActive) {
    return null;
  }
  return user;
}

async function invalidatePendingOtps(userId: string) {
  await prisma.appointmentManageOtp.updateMany({
    where: { userId, usedAt: null },
    data: { usedAt: new Date() },
  });
}

async function assertIssueRateLimit(userId: string) {
  const since = new Date(Date.now() - ISSUE_WINDOW_MS);
  const recent = await prisma.appointmentManageOtp.count({
    where: { userId, createdAt: { gte: since } },
  });
  if (recent >= MAX_ISSUE_PER_WINDOW) {
    throw new AppError(
      429,
      "Too many verification codes requested. Please wait a few minutes and try again.",
    );
  }
}

/**
 * Start manage OTP. Always returns a generic success for unknown emails
 * so callers cannot enumerate patient accounts — except when SMTP fails for a real patient.
 */
export async function requestAppointmentManageOtp(input: { email: string }) {
  const email = input.email.trim().toLowerCase();
  const generic = {
    success: true as const,
    email,
    expiresInSeconds: otpTtlSeconds(),
    message: "If that email is registered, a verification code has been sent.",
  };

  const patient = await findPatientByEmail(email);
  if (!patient) {
    return generic;
  }

  await assertIssueRateLimit(patient.id);

  const code = generateOtpCode();
  const expiresInSeconds = otpTtlSeconds();
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

  await invalidatePendingOtps(patient.id);

  await prisma.appointmentManageOtp.create({
    data: {
      userId: patient.id,
      email: patient.email,
      codeHash: hashOtp(code),
      expiresAt,
    },
  });

  try {
    await sendManageOtpEmail({
      to: patient.email,
      fullName: patient.fullName,
      code,
      expiresInSeconds,
    });
  } catch (error) {
    await invalidatePendingOtps(patient.id);
    throw error;
  }

  return {
    success: true as const,
    email: patient.email,
    expiresInSeconds,
    message: "We sent a verification code to your email. Enter it to manage your appointments.",
  };
}

export async function resendAppointmentManageOtp(input: { email: string }) {
  const email = input.email.trim().toLowerCase();
  const pending = await prisma.appointmentManageOtp.findFirst({
    where: {
      email,
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!pending) {
    throw new AppError(400, "No pending verification found for this email. Request a new code.");
  }

  const ageSeconds = (Date.now() - pending.createdAt.getTime()) / 1000;
  if (ageSeconds < RESEND_COOLDOWN_SECONDS) {
    const wait = Math.ceil(RESEND_COOLDOWN_SECONDS - ageSeconds);
    throw new AppError(429, `Please wait ${wait} second${wait === 1 ? "" : "s"} before requesting a new code.`);
  }

  return requestAppointmentManageOtp({ email });
}

export async function verifyAppointmentManageOtp(input: { email: string; otp: string }) {
  const email = input.email.trim().toLowerCase();
  const otp = (input.otp || "").replace(/\D/g, "");
  if (otp.length !== 6) {
    throw new AppError(400, "Enter the 6-digit verification code from your email.");
  }

  const pending = await prisma.appointmentManageOtp.findFirst({
    where: {
      email,
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!pending) {
    throw new AppError(400, "No pending verification found. Request a new code.");
  }

  if (pending.attempts >= MAX_ATTEMPTS) {
    await invalidatePendingOtps(pending.userId);
    throw new AppError(429, "Too many incorrect attempts. Please request a new code.");
  }

  if (!hashesMatch(pending.codeHash, hashOtp(otp))) {
    await prisma.appointmentManageOtp.update({
      where: { id: pending.id },
      data: { attempts: { increment: 1 } },
    });
    const remaining = MAX_ATTEMPTS - pending.attempts - 1;
    throw new AppError(
      400,
      remaining > 0
        ? `Incorrect verification code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`
        : "Incorrect verification code. Please request a new code.",
    );
  }

  const patient = await findPatientByEmail(email);
  if (!patient || patient.id !== pending.userId) {
    await invalidatePendingOtps(pending.userId);
    throw new AppError(404, "Patient account not found for this email.");
  }

  const now = new Date();
  await prisma.appointmentManageOtp.update({
    where: { id: pending.id },
    data: { usedAt: now },
  });

  // One active manage session per patient.
  await prisma.appointmentManageSession.updateMany({
    where: { userId: patient.id, revokedAt: null },
    data: { revokedAt: now },
  });

  const rawToken = createRawToken();
  const expiresAt = new Date(Date.now() + sessionTtlSeconds() * 1000);
  await prisma.appointmentManageSession.create({
    data: {
      tokenHash: hashToken(rawToken),
      userId: patient.id,
      email: patient.email,
      expiresAt,
    },
  });

  return {
    success: true as const,
    sessionToken: rawToken,
    patientId: patient.id,
    email: patient.email,
    fullName: patient.fullName,
    expiresInSeconds: sessionTtlSeconds(),
    message: "Email verified. You can now view, reschedule, or cancel your appointments.",
  };
}

export async function requireManageSession(sessionToken: string) {
  const raw = (sessionToken || "").trim();
  if (!raw || raw.length < 20) {
    throw new AppError(401, "Manage session required. Verify your email OTP first.");
  }

  const session = await prisma.appointmentManageSession.findUnique({
    where: { tokenHash: hashToken(raw) },
    include: { user: true },
  });

  if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
    throw new AppError(401, "Manage session expired or invalid. Verify your email OTP again.");
  }

  if (session.user.role !== Role.PATIENT || !session.user.isActive) {
    throw new AppError(403, "This account cannot manage appointments.");
  }

  return {
    sessionId: session.id,
    patientId: session.userId,
    email: session.email,
    fullName: session.user.fullName,
  };
}

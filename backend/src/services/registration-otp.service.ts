import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { Role } from "@prisma/client";
import { env } from "../config/env.js";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import {
  generateUniqueReference,
  hashPassword,
  signAccessToken,
  toPrismaRole,
  toPublicUser,
} from "./auth.helpers.js";
import { ensureDoctorProfileForUser } from "./doctor-profile.service.js";
import { sendEmail } from "./mailer.service.js";

const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 30;
const ALLOWED_PUBLIC_ROLES = new Set(["patient", "doctor"] as const);

type PublicSignupRole = "patient" | "doctor";

function hashOtp(code: string) {
  return createHmac("sha256", env.JWT_SECRET).update(`registration-otp:${code}`).digest("hex");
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

function assertPublicSignupRole(role: string): PublicSignupRole {
  if (!ALLOWED_PUBLIC_ROLES.has(role as PublicSignupRole)) {
    throw new AppError(400, "Public sign-up only supports patient or doctor accounts.");
  }
  return role as PublicSignupRole;
}

function ttlSeconds() {
  return env.REGISTRATION_OTP_TTL_SECONDS;
}

async function sendRegistrationOtpEmail(input: {
  to: string;
  fullName: string;
  code: string;
  expiresInSeconds: number;
}) {
  const minutes = Math.max(1, Math.round(input.expiresInSeconds / 60));
  const safeName = escapeHtml(input.fullName.trim() || "there");
  const subject = "Verify your AI Receptionist account";
  const text = [
    `Hi ${input.fullName.trim() || "there"},`,
    "",
    `Your verification code is ${input.code}.`,
    `It expires in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    "",
    "If you did not request this, you can ignore this email.",
  ].join("\n");
  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;max-width:520px">
      <p>Hi ${safeName},</p>
      <p>Use this code to finish creating your AI Receptionist account:</p>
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

async function findActivePending(email: string) {
  return prisma.registrationOtp.findFirst({
    where: {
      email,
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });
}

async function invalidatePending(email: string) {
  await prisma.registrationOtp.updateMany({
    where: { email, usedAt: null },
    data: { usedAt: new Date() },
  });
}

export async function startRegistration(input: {
  fullName: string;
  email: string;
  password: string;
  role: string;
}) {
  const role = assertPublicSignupRole(input.role);
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim().replace(/\s+/g, " ");

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new AppError(409, "An account with this email already exists");
  }

  const prismaRole = toPrismaRole(role);
  if (prismaRole === Role.SUPER_ADMIN || prismaRole === Role.CLINIC_STAFF) {
    throw new AppError(400, "Public sign-up cannot create administrator accounts.");
  }

  const passwordHash = await hashPassword(input.password);
  const code = generateOtpCode();
  const expiresInSeconds = ttlSeconds();
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

  await invalidatePending(email);

  await prisma.registrationOtp.create({
    data: {
      email,
      fullName,
      passwordHash,
      role: prismaRole,
      codeHash: hashOtp(code),
      expiresAt,
    },
  });

  try {
    await sendRegistrationOtpEmail({
      to: email,
      fullName,
      code,
      expiresInSeconds,
    });
  } catch (error) {
    await invalidatePending(email);
    throw error;
  }

  return {
    requiresVerification: true as const,
    email,
    expiresInSeconds,
    message: "We sent a verification code to your email. Enter it to activate your account.",
  };
}

export async function verifyRegistrationOtp(input: { email: string; otp: string }) {
  const email = input.email.trim().toLowerCase();
  const otp = (input.otp || "").replace(/\D/g, "");
  if (otp.length !== 6) {
    throw new AppError(400, "Enter the 6-digit verification code from your email.");
  }

  const pending = await findActivePending(email);
  if (!pending) {
    throw new AppError(400, "No pending verification found for this email. Start sign-up again.");
  }

  if (pending.attempts >= MAX_ATTEMPTS) {
    await invalidatePending(email);
    throw new AppError(429, "Too many incorrect attempts. Please sign up again to get a new code.");
  }

  if (!hashesMatch(pending.codeHash, hashOtp(otp))) {
    await prisma.registrationOtp.update({
      where: { id: pending.id },
      data: { attempts: { increment: 1 } },
    });
    const remaining = MAX_ATTEMPTS - pending.attempts - 1;
    throw new AppError(
      400,
      remaining > 0
        ? `Incorrect verification code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`
        : "Incorrect verification code. Please sign up again to get a new code.",
    );
  }

  if (pending.role === Role.SUPER_ADMIN || pending.role === Role.CLINIC_STAFF) {
    await invalidatePending(email);
    throw new AppError(400, "Public sign-up cannot create administrator accounts.");
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    await invalidatePending(email);
    throw new AppError(409, "An account with this email already exists");
  }

  const reference = await generateUniqueReference(pending.role);
  const now = new Date();

  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        email: pending.email,
        fullName: pending.fullName,
        passwordHash: pending.passwordHash,
        role: pending.role,
        reference,
        isActive: true,
        emailVerifiedAt: now,
      },
    });
    await tx.registrationOtp.update({
      where: { id: pending.id },
      data: { usedAt: now },
    });
    return created;
  });

  if (user.role === Role.DOCTOR) {
    await ensureDoctorProfileForUser(user.id);
  }

  const token = signAccessToken(user);
  return {
    user: toPublicUser(user),
    token,
    message: "Email verified. Your account is ready.",
  };
}

export async function resendRegistrationOtp(input: { email: string }) {
  const email = input.email.trim().toLowerCase();
  const pending = await findActivePending(email);
  if (!pending) {
    throw new AppError(400, "No pending verification found for this email. Start sign-up again.");
  }

  const ageSeconds = (Date.now() - pending.createdAt.getTime()) / 1000;
  if (ageSeconds < RESEND_COOLDOWN_SECONDS) {
    const wait = Math.ceil(RESEND_COOLDOWN_SECONDS - ageSeconds);
    throw new AppError(429, `Please wait ${wait} second${wait === 1 ? "" : "s"} before requesting a new code.`);
  }

  if (pending.role === Role.SUPER_ADMIN || pending.role === Role.CLINIC_STAFF) {
    await invalidatePending(email);
    throw new AppError(400, "Public sign-up cannot create administrator accounts.");
  }

  const code = generateOtpCode();
  const expiresInSeconds = ttlSeconds();
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

  await invalidatePending(email);

  await prisma.registrationOtp.create({
    data: {
      email: pending.email,
      fullName: pending.fullName,
      passwordHash: pending.passwordHash,
      role: pending.role,
      codeHash: hashOtp(code),
      expiresAt,
    },
  });

  try {
    await sendRegistrationOtpEmail({
      to: email,
      fullName: pending.fullName,
      code,
      expiresInSeconds,
    });
  } catch (error) {
    await invalidatePending(email);
    throw error;
  }

  return {
    requiresVerification: true as const,
    email,
    expiresInSeconds,
    message: "A new verification code has been sent to your email.",
  };
}

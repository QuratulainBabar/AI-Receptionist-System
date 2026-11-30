import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { Role, type User } from "@prisma/client";
import { env } from "../config/env.js";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import { signAccessToken, toPublicUser, verifyPassword } from "./auth.helpers.js";
import { isDemoLoginEmail } from "./ensure-demo-accounts.service.js";
import { sendEmail } from "./mailer.service.js";

function issueDirectSession(user: User) {
  const token = signAccessToken(user);
  return {
    requiresVerification: false as const,
    user: toPublicUser(user),
    token,
    message: "Signed in.",
  };
}

const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 30;
/** Max new login OTP emails per user within the rate window. */
const MAX_ISSUE_PER_WINDOW = 5;
const ISSUE_WINDOW_MS = 15 * 60 * 1000;

function hashOtp(code: string) {
  return createHmac("sha256", env.JWT_SECRET).update(`login-otp:${code}`).digest("hex");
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

function ttlSeconds() {
  return env.LOGIN_OTP_TTL_SECONDS;
}

async function sendLoginOtpEmail(input: {
  to: string;
  fullName: string;
  code: string;
  expiresInSeconds: number;
}) {
  const minutes = Math.max(1, Math.round(input.expiresInSeconds / 60));
  const safeName = escapeHtml(input.fullName.trim() || "there");
  const subject = "Your AI Receptionist sign-in code";
  const text = [
    `Hi ${input.fullName.trim() || "there"},`,
    "",
    `Your sign-in verification code is ${input.code}.`,
    `It expires in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    "",
    "If you did not try to sign in, change your password and contact support.",
  ].join("\n");
  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;max-width:520px">
      <p>Hi ${safeName},</p>
      <p>Use this code to finish signing in to AI Receptionist:</p>
      <p style="font-size:28px;font-weight:700;letter-spacing:0.2em;margin:20px 0">${escapeHtml(input.code)}</p>
      <p style="color:#64748b;font-size:14px">This code expires in ${minutes} minute${minutes === 1 ? "" : "s"}.</p>
      <p style="color:#64748b;font-size:14px">If you did not try to sign in, change your password and contact support.</p>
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
  return prisma.loginOtp.findFirst({
    where: {
      email,
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });
}

async function invalidatePendingForUser(userId: string) {
  await prisma.loginOtp.updateMany({
    where: { userId, usedAt: null },
    data: { usedAt: new Date() },
  });
}

async function assertIssueRateLimit(userId: string) {
  const since = new Date(Date.now() - ISSUE_WINDOW_MS);
  const recent = await prisma.loginOtp.count({
    where: { userId, createdAt: { gte: since } },
  });
  if (recent >= MAX_ISSUE_PER_WINDOW) {
    throw new AppError(
      429,
      "Too many sign-in codes requested. Please wait a few minutes and try again.",
    );
  }
}

async function issueLoginOtpForUser(user: User) {
  await assertIssueRateLimit(user.id);

  const code = generateOtpCode();
  const expiresInSeconds = ttlSeconds();
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

  await invalidatePendingForUser(user.id);

  await prisma.loginOtp.create({
    data: {
      userId: user.id,
      email: user.email,
      codeHash: hashOtp(code),
      expiresAt,
    },
  });

  try {
    await sendLoginOtpEmail({
      to: user.email,
      fullName: user.fullName,
      code,
      expiresInSeconds,
    });
  } catch (error) {
    await invalidatePendingForUser(user.id);
    throw error;
  }

  return {
    requiresVerification: true as const,
    email: user.email,
    expiresInSeconds,
    message: "We sent a verification code to your email. Enter it to finish signing in.",
  };
}

/**
 * Doctor / clinic-staff / patient login: password check first, then email OTP.
 * Published demo doctor skips OTP. Super Admin must use the admin login path.
 */
export async function startLoginTwoFactor(input: { email: string; password: string }) {
  const email = input.email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.role === Role.SUPER_ADMIN) {
    throw new AppError(401, "Invalid email or password");
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    throw new AppError(401, "Invalid email or password");
  }

  if (!user.isActive) {
    throw new AppError(403, "This account has been deactivated. Contact support.");
  }

  if (isDemoLoginEmail(email)) {
    return issueDirectSession(user);
  }

  return issueLoginOtpForUser(user);
}

/** Super Admin login: password check first, then email OTP (demo admin skips OTP). */
export async function startAdminLoginTwoFactor(input: { email: string; password: string }) {
  const email = input.email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.role !== Role.SUPER_ADMIN) {
    throw new AppError(401, "Invalid admin email or password");
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    throw new AppError(401, "Invalid admin email or password");
  }

  if (!user.isActive) {
    throw new AppError(403, "This admin account has been deactivated.");
  }

  if (isDemoLoginEmail(email)) {
    return issueDirectSession(user);
  }

  return issueLoginOtpForUser(user);
}

export async function verifyLoginOtp(input: { email: string; otp: string }) {
  const email = input.email.trim().toLowerCase();
  const otp = (input.otp || "").replace(/\D/g, "");
  if (otp.length !== 6) {
    throw new AppError(400, "Enter the 6-digit verification code from your email.");
  }

  const pending = await findActivePending(email);
  if (!pending) {
    throw new AppError(400, "No pending sign-in verification found. Sign in again.");
  }

  if (pending.attempts >= MAX_ATTEMPTS) {
    await invalidatePendingForUser(pending.userId);
    throw new AppError(429, "Too many incorrect attempts. Please sign in again.");
  }

  if (!hashesMatch(pending.codeHash, hashOtp(otp))) {
    await prisma.loginOtp.update({
      where: { id: pending.id },
      data: { attempts: { increment: 1 } },
    });
    const remaining = MAX_ATTEMPTS - pending.attempts - 1;
    throw new AppError(
      400,
      remaining > 0
        ? `Incorrect verification code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`
        : "Incorrect verification code. Please sign in again.",
    );
  }

  const user = await prisma.user.findUnique({ where: { id: pending.userId } });
  if (!user || !user.isActive) {
    await invalidatePendingForUser(pending.userId);
    throw new AppError(403, "This account is no longer available. Contact support.");
  }

  await prisma.loginOtp.update({
    where: { id: pending.id },
    data: { usedAt: new Date() },
  });

  const token = signAccessToken(user);
  return {
    user: toPublicUser(user),
    token,
    message: "Verification successful. You are signed in.",
  };
}

export async function resendLoginOtp(input: { email: string }) {
  const email = input.email.trim().toLowerCase();
  const pending = await findActivePending(email);
  if (!pending) {
    throw new AppError(400, "No pending sign-in verification found. Sign in again.");
  }

  const ageSeconds = (Date.now() - pending.createdAt.getTime()) / 1000;
  if (ageSeconds < RESEND_COOLDOWN_SECONDS) {
    const wait = Math.ceil(RESEND_COOLDOWN_SECONDS - ageSeconds);
    throw new AppError(429, `Please wait ${wait} second${wait === 1 ? "" : "s"} before requesting a new code.`);
  }

  const user = await prisma.user.findUnique({ where: { id: pending.userId } });
  if (!user || !user.isActive) {
    await invalidatePendingForUser(pending.userId);
    throw new AppError(403, "This account is no longer available. Contact support.");
  }

  return issueLoginOtpForUser(user);
}

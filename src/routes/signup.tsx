import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { Button, Field, Input } from "@/components/ui/primitives";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { authApi, formatApiError } from "@/lib/api";
import { getSession, homeForRole, saveAuth } from "@/lib/session";
import { Mail, Lock, UserCircle2, ArrowRight, CheckCircle2, ShieldCheck } from "lucide-react";

export const Route = createFileRoute("/signup")({
  beforeLoad: () => {
    if (typeof window === "undefined") return;
    const session = getSession();
    if (!session?.token) return;
    if (session.role === "doctor") {
      throw redirect({ to: "/doctor/profile", search: { setup: "1" } });
    }
    throw redirect({ to: homeForRole(session.role) });
  },
  head: () => ({
    meta: [
      { title: "Create an account — AI Receptionist" },
      {
        name: "description",
        content: "Create a doctor account to use the AI Receptionist appointment system.",
      },
      { property: "og:title", content: "Create an account — AI Receptionist" },
      {
        property: "og:description",
        content: "Create your doctor account for the AI Receptionist.",
      },
    ],
  }),
  component: SignupPage,
});

type SignupStep = "details" | "verify";

function SignupPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<SignupStep>("details");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [expiresInSeconds, setExpiresInSeconds] = useState(600);
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setTimeout(() => setResendCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

  async function finishLogin(result: Awaited<ReturnType<typeof authApi.verifySignupOtp>>) {
    saveAuth(result.user, result.token);
    if (result.user.role !== "doctor") {
      await navigate({ to: homeForRole(result.user.role) });
      return;
    }
    await navigate({
      to: "/doctor/profile",
      search: { setup: "1" },
      replace: true,
    });
  }

  async function submitDetails(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setInfo("");

    if (fullName.trim().length < 2) {
      setError("Full name must be at least 2 characters.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      const result = await authApi.signup({
        fullName: fullName.trim(),
        email: email.trim(),
        password,
        role: "doctor",
      });
      setExpiresInSeconds(result.expiresInSeconds);
      setResendCooldown(30);
      setOtp("");
      setInfo(result.message);
      setStep("verify");
    } catch (err) {
      setError(formatApiError(err, "Unable to start account verification."));
    } finally {
      setLoading(false);
    }
  }

  async function submitOtp(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setInfo("");

    if (!/^\d{6}$/.test(otp)) {
      setError("Enter the 6-digit verification code from your email.");
      return;
    }

    setLoading(true);
    try {
      const result = await authApi.verifySignupOtp({
        email: email.trim(),
        otp,
      });
      await finishLogin(result);
    } catch (err) {
      setError(formatApiError(err, "Unable to verify the code."));
    } finally {
      setLoading(false);
    }
  }

  async function resendOtp() {
    setError("");
    setInfo("");
    setResendLoading(true);
    try {
      const result = await authApi.resendSignupOtp({ email: email.trim() });
      setExpiresInSeconds(result.expiresInSeconds);
      setResendCooldown(30);
      setOtp("");
      setInfo(result.message);
    } catch (err) {
      setError(formatApiError(err, "Unable to resend the verification code."));
    } finally {
      setResendLoading(false);
    }
  }

  const expiryMinutes = Math.max(1, Math.round(expiresInSeconds / 60));

  if (step === "verify") {
    return (
      <AuthLayout
        variant="signup"
        title="Verify your email"
        footer={
          <p>
            Wrong email?{" "}
            <button
              type="button"
              className="font-bold text-blue-600 transition-colors hover:text-blue-700"
              onClick={() => {
                setStep("details");
                setOtp("");
                setError("");
                setInfo("");
              }}
            >
              Go back
            </button>
          </p>
        }
      >
        <form className="space-y-3" onSubmit={submitOtp} autoComplete="off">
          <div className="rounded-xl border border-blue-100 bg-blue-50/70 px-3.5 py-3 text-[12.5px] text-slate-600">
            <p className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-blue-600" strokeWidth={2.3} />
              <span>
                We sent a 6-digit code to <span className="font-semibold text-slate-900">{email.trim()}</span>.
                It expires in about {expiryMinutes} minute{expiryMinutes === 1 ? "" : "s"}.
              </span>
            </p>
          </div>

          <Field label="Verification code" required>
            <InputOTP
              maxLength={6}
              value={otp}
              onChange={(value) => setOtp(value.replace(/\D/g, "").slice(0, 6))}
              containerClassName="justify-between gap-1.5 sm:gap-2"
            >
              <InputOTPGroup className="w-full justify-between gap-1.5 sm:gap-2">
                {Array.from({ length: 6 }).map((_, index) => (
                  <InputOTPSlot
                    key={index}
                    index={index}
                    className="!h-11 !w-11 !rounded-lg !border !border-input !text-base !font-semibold first:!rounded-lg last:!rounded-lg"
                  />
                ))}
              </InputOTPGroup>
            </InputOTP>
          </Field>

          {info ? (
            <div
              className="rounded-xl p-4 text-[13px] font-medium"
              style={{
                background:
                  "linear-gradient(135deg, rgba(16, 185, 129, 0.1), rgba(16, 185, 129, 0.03))",
                borderLeft: "3px solid #10B981",
                color: "#047857",
              }}
            >
              {info}
            </div>
          ) : null}

          {error ? (
            <div
              className="rounded-xl p-4 text-[13px] font-medium"
              style={{
                background:
                  "linear-gradient(135deg, rgba(239, 68, 68, 0.1), rgba(239, 68, 68, 0.03))",
                borderLeft: "3px solid #EF4444",
                color: "#DC2626",
              }}
            >
              {error}
            </div>
          ) : null}

          <Button
            type="submit"
            size="lg"
            className="!h-10 w-full rounded-lg text-[13px]"
            disabled={loading || otp.length !== 6}
          >
            {loading ? (
              <span className="flex items-center gap-2">
                <svg className="animate-spin size-4.5" viewBox="0 0 24 24" fill="none">
                  <circle
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="3"
                    className="opacity-25"
                  />
                  <path
                    fill="currentColor"
                    className="opacity-75"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                  />
                </svg>
                Verifying…
              </span>
            ) : (
              <span className="flex items-center gap-2">
                Verify and create account
                <ArrowRight className="size-4.5" strokeWidth={2.3} />
              </span>
            )}
          </Button>

          <div className="pt-1 text-center text-[12.5px] text-muted-foreground">
            Didn&apos;t get the code?{" "}
            <button
              type="button"
              className="font-bold text-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={resendLoading || resendCooldown > 0}
              onClick={() => void resendOtp()}
            >
              {resendLoading
                ? "Sending…"
                : resendCooldown > 0
                  ? `Resend in ${resendCooldown}s`
                  : "Resend OTP"}
            </button>
          </div>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      variant="signup"
      title="Create your clinic account"
      footer={
        <p>
          Already have an account?{" "}
          <Link
            to="/login"
            className="font-bold text-blue-600 no-underline transition-colors hover:text-blue-700 hover:no-underline focus:no-underline active:no-underline"
          >
            Sign in
          </Link>
        </p>
      }
    >
      <form className="space-y-2.5" onSubmit={submitDetails} autoComplete="off">
        <Field label="Full name" required>
          <div className="relative">
            <UserCircle2
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 size-4.5 text-muted-foreground/60"
              strokeWidth={2}
            />
            <Input
              className="!h-10 !rounded-lg !pl-10 !text-[12px]"
              placeholder="Enter your full name"
              name="signup-full-name"
              autoComplete="off"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
            />
          </div>
        </Field>

        <Field label="Email" required>
          <div className="relative">
            <Mail
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 size-4.5 text-muted-foreground/60"
              strokeWidth={2}
            />
            <Input
              type="email"
              placeholder="you@clinicpractice.com"
              name="signup-email"
              autoComplete="off"
              readOnly
              onFocus={(e) => e.currentTarget.removeAttribute("readonly")}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="!h-10 !rounded-lg !pl-10 !text-[12px]"
            />
          </div>
        </Field>

        <Field label="Create password" required>
          <div className="relative">
            <Lock
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 size-4.5 text-muted-foreground/60"
              strokeWidth={2}
            />
            <Input
              type="password"
              placeholder="Minimum 8 characters"
              name="signup-password"
              autoComplete="new-password"
              readOnly
              onFocus={(e) => e.currentTarget.removeAttribute("readonly")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={8}
              required
              className="!h-10 !rounded-lg !pl-10 !text-[12px]"
            />
          </div>
        </Field>

        <Field label="Confirm password" required>
          <div className="relative">
            <Lock
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 size-4.5 text-muted-foreground/60"
              strokeWidth={2}
            />
            <Input
              type="password"
              placeholder="Re-enter your password"
              name="signup-confirm-password"
              autoComplete="new-password"
              readOnly
              onFocus={(e) => e.currentTarget.removeAttribute("readonly")}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              required
              className="!h-10 !rounded-lg !pl-10 !text-[12px]"
            />
          </div>
          {confirmPassword && password !== confirmPassword ? (
            <p className="text-[11.5px] font-semibold text-destructive flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-destructive" />
              Passwords don&apos;t match
            </p>
          ) : confirmPassword && password === confirmPassword ? (
            <p className="text-[11.5px] font-semibold text-emerald-600 flex items-center gap-1.5">
              <CheckCircle2 className="size-3.5" strokeWidth={3} />
              Passwords match
            </p>
          ) : null}
        </Field>

        <label className="flex items-start gap-3 cursor-pointer group pt-1">
          <div className="grid size-[18px] mt-0.5 place-items-center rounded-md border-2 border-border bg-card transition-all group-hover:border-blue-500/50 shrink-0">
            <input type="checkbox" className="sr-only peer" defaultChecked />
            <div className="opacity-0 peer-checked:opacity-100 transition-opacity text-blue-600">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path
                  d="M2 6.5L4.5 9L10 3"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </div>
          <span className="text-[12.5px] leading-relaxed text-muted-foreground">
            I agree to the{" "}
            <a href="#" className="font-bold text-blue-600 no-underline hover:no-underline focus:no-underline active:no-underline">
              Terms of Service
            </a>{" "}
            and{" "}
            <a href="#" className="font-bold text-blue-600 no-underline hover:no-underline focus:no-underline active:no-underline">
              Privacy Policy
            </a>
            .
          </span>
        </label>

        {error ? (
          <div
            className="rounded-xl p-4 text-[13px] font-medium"
            style={{
              background:
                "linear-gradient(135deg, rgba(239, 68, 68, 0.1), rgba(239, 68, 68, 0.03))",
              borderLeft: "3px solid #EF4444",
              color: "#DC2626",
            }}
          >
            {error}
          </div>
        ) : null}

        <Button
          type="submit"
          size="lg"
          className="!h-10 w-full rounded-lg text-[13px]"
          disabled={loading}
        >
          {loading ? (
            <span className="flex items-center gap-2">
              <svg className="animate-spin size-4.5" viewBox="0 0 24 24" fill="none">
                <circle
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="3"
                  className="opacity-25"
                />
                <path
                  fill="currentColor"
                  className="opacity-75"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                />
              </svg>
              Sending verification code…
            </span>
          ) : (
            <span className="flex items-center gap-2">
              Continue
              <ArrowRight className="size-4.5" strokeWidth={2.3} />
            </span>
          )}
        </Button>
      </form>
    </AuthLayout>
  );
}

import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { Button, Field, Input, SectionLabel } from "@/components/ui/primitives";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { authApi, formatApiError } from "@/lib/api";
import { demoCredentials } from "@/lib/mock-data";
import { getSession, homeForRole, saveAuth } from "@/lib/session";
import { Eye, EyeOff, Mail, Lock, ArrowRight, ShieldCheck } from "lucide-react";

export const Route = createFileRoute("/login")({
  beforeLoad: () => {
    if (typeof window === "undefined") return;
    const session = getSession();
    if (session?.token) {
      throw redirect({ to: homeForRole(session.role) });
    }
  },
  head: () => ({
    meta: [
      { title: "Sign in — AI Receptionist" },
      {
        name: "description",
        content:
          "Sign in to the AI Receptionist: patients book appointments by chat, doctors manage their schedule and patient records.",
      },
      { property: "og:title", content: "Sign in — AI Receptionist" },
      {
        property: "og:description",
        content: "AI-powered medical reception for patients and doctors.",
      },
    ],
  }),
  component: LoginPage,
});

type LoginStep = "credentials" | "verify";

function LoginPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<LoginStep>("credentials");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [expiresInSeconds, setExpiresInSeconds] = useState(600);
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setTimeout(() => setResendCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

  function fill(index: number) {
    const demo = demoCredentials[index]!;
    setEmail(demo.email);
    setPassword(demo.password);
    setError("");
    setInfo("");
    setStep("credentials");
    setOtp("");
  }

  async function finishLogin(result: { user: Parameters<typeof saveAuth>[0]; token: string }) {
    saveAuth(result.user, result.token);
    if (result.user.role === "doctor") {
      await navigate({ to: "/doctor", search: { checkout: undefined } });
      return;
    }
    await navigate({ to: homeForRole(result.user.role) });
  }

  async function submitCredentials(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setInfo("");
    setLoading(true);
    try {
      const trimmedEmail = email.trim();
      const isAdminDemo = demoCredentials.some(
        (demo) => demo.role === "admin" && demo.email.toLowerCase() === trimmedEmail.toLowerCase(),
      );
      const result = isAdminDemo
        ? await authApi.adminLogin({ email: trimmedEmail, password })
        : await authApi.login({ email: trimmedEmail, password });

      // Demo Doctor / Demo Super Admin: password only — no OTP step.
      if ("token" in result && result.token && result.user) {
        await finishLogin({ user: result.user, token: result.token });
        return;
      }

      setExpiresInSeconds(result.expiresInSeconds);
      setResendCooldown(30);
      setOtp("");
      setInfo(result.message);
      setStep("verify");
    } catch (err) {
      setError(formatApiError(err, "Unable to sign in."));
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
      const result = await authApi.verifyLoginOtp({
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
      const result = await authApi.resendLoginOtp({ email: email.trim() });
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
        title="Verify it's you"
        footer={
          <p>
            Not you?{" "}
            <button
              type="button"
              className="font-bold text-blue-600 transition-colors hover:text-blue-700"
              onClick={() => {
                setStep("credentials");
                setOtp("");
                setError("");
                setInfo("");
              }}
            >
              Back to sign in
            </button>
          </p>
        }
      >
        <form className="space-y-3" onSubmit={submitOtp} autoComplete="off">
          <div className="rounded-xl border border-blue-100 bg-blue-50/70 px-3.5 py-3 text-[12.5px] text-slate-600">
            <p className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-blue-600" strokeWidth={2.3} />
              <span>
                We sent a 6-digit sign-in code to{" "}
                <span className="font-semibold text-slate-900">{email.trim()}</span>. It expires in
                about {expiryMinutes} minute{expiryMinutes === 1 ? "" : "s"}.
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
                Verify and continue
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
      title="Welcome back"
      footer={
        <p>
          New here?{" "}
          <Link
            to="/signup"
            className="font-bold text-blue-600 no-underline transition-colors hover:text-blue-700 hover:no-underline focus:no-underline active:no-underline"
          >
            Create an account
          </Link>
        </p>
      }
    >
      <form className="space-y-2.5" onSubmit={submitCredentials}>
        <Field label="Email address" required>
          <div className="relative">
            <Mail
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 size-4.5 text-muted-foreground/60"
              strokeWidth={2}
            />
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@clinic.com"
              autoComplete="username"
              required
              className="!h-10 !rounded-lg !pl-10 !text-[12px]"
            />
          </div>
        </Field>

        <Field label="Password" required>
          <div className="relative">
            <Lock
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 size-4.5 text-muted-foreground/60"
              strokeWidth={2}
            />
            <Input
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              autoComplete="current-password"
              required
              className="!h-10 !rounded-lg !pl-10 !pr-12 !text-[12px]"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 grid size-9 place-items-center rounded-lg text-muted-foreground/70 hover:text-foreground transition-colors"
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? (
                <EyeOff className="size-4.5" strokeWidth={2} />
              ) : (
                <Eye className="size-4.5" strokeWidth={2} />
              )}
            </button>
          </div>
        </Field>

        <div className="flex items-center justify-between pt-1">
          <label className="flex items-center gap-2.5 cursor-pointer group">
            <div className="grid size-[18px] place-items-center rounded-md border-2 border-border bg-card transition-all group-hover:border-blue-500/50">
              <input type="checkbox" defaultChecked className="sr-only peer" />
              <div className="opacity-0 peer-checked:opacity-100 transition-opacity text-blue-600">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 12 12"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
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
            <span className="text-[13px] font-medium text-muted-foreground">Remember me</span>
          </label>
          <Link
            to="/forgot-password"
            className="text-[13px] font-bold text-blue-600 no-underline transition-colors hover:no-underline focus:no-underline active:no-underline"
          >
            Forgot password?
          </Link>
        </div>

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
              Checking credentials…
            </span>
          ) : (
            <span className="flex items-center gap-2">
              Sign in
              <ArrowRight className="size-4.5" strokeWidth={2.3} />
            </span>
          )}
        </Button>
      </form>

      <div className="mt-4">
        <div className="mb-3 flex items-center gap-4">
          <div className="flex-1 h-px bg-border" />
          <SectionLabel className="!text-[10.5px]">Or try demo instantly</SectionLabel>
          <div className="flex-1 h-px bg-border" />
        </div>
        <div className="space-y-3">
          {demoCredentials.map((demo, index) => (
            <div
              key={demo.email}
              className="flex items-center justify-between gap-3 rounded-xl border border-sky-200/80 bg-sky-50 p-3.5 transition-all hover:-translate-y-0.5 hover:border-sky-300 hover:bg-sky-100/70 hover:shadow-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-bold text-foreground">Demo {demo.label}</p>
                <p className="font-mono text-[11.5px] leading-relaxed text-muted-foreground/80">
                  {demo.email}
                  <br />
                  {demo.password}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 rounded-xl"
                onClick={() => fill(index)}
              >
                Use demo
              </Button>
            </div>
          ))}
        </div>
      </div>
    </AuthLayout>
  );
}

import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters"),
  JWT_EXPIRES_IN: z.string().default("90d"),
  PORT: z.coerce.number().default(4000),
  CLIENT_URL: z.string().default("http://localhost:8081"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PUBLIC_API_URL: z.string().default("http://localhost:4000"),
  SYNTHFLOW_API_KEY: z.string().optional().default(""),
  SYNTHFLOW_WORKSPACE_ID: z.string().optional().default(""),
  SYNTHFLOW_WEBHOOK_SECRET: z.string().optional().default(""),
  SYNTHFLOW_API_BASE_URL: z.string().default("https://api.us.synthflow.ai/v2"),
  SYNTHFLOW_AGENT_ID: z.string().optional().default(""),
  SYNTHFLOW_PHONE_NUMBER: z.string().optional().default(""),
  /** When set, every booking OTP SMS goes to this number instead of the inbound caller. */
  BOOKING_OTP_SMS_TO: z.string().optional().default("").transform((v) => v.trim()),
  SYNTHFLOW_SYNC_WEBHOOKS: z
    .enum(["true", "false"])
    .optional()
    .default("true")
    .transform((v) => v === "true"),
  /** Booking OTP / demo code validity window (default 10 minutes for voice calls). */
  OTP_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(600),
  /** Public signup email OTP lifetime (independent of booking OTP). */
  REGISTRATION_OTP_TTL_SECONDS: z.coerce.number().int().min(60).max(1800).default(600),
  /** Login / admin-login email 2FA OTP lifetime (independent of booking + signup OTP). */
  LOGIN_OTP_TTL_SECONDS: z.coerce.number().int().min(60).max(1800).default(600),
  /** Appointment manage (cancel/reschedule) email OTP lifetime. */
  APPOINTMENT_MANAGE_OTP_TTL_SECONDS: z.coerce.number().int().min(60).max(1800).default(600),
  /** Session lifetime after manage OTP verify (seconds). */
  APPOINTMENT_MANAGE_SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  STRIPE_SECRET_KEY: z.string().optional().default("").transform((v) => v.trim()),
  STRIPE_PUBLISHABLE_KEY: z.string().optional().default("").transform((v) => v.trim()),
  STRIPE_WEBHOOK_SECRET: z.string().optional().default("").transform((v) => v.trim()),
  /** Outbound email (appointment confirmations, registration OTP, etc.). */
  SMTP_HOST: z.string().optional().default("").transform((v) => v.trim()),
  SMTP_PORT: z.coerce.number().int().default(587),
  SMTP_USER: z.string().optional().default("").transform((v) => v.trim()),
  SMTP_PASS: z.string().optional().default(""),
  SMTP_FROM: z.string().optional().default("").transform((v) => v.trim()),
  CLINIC_TIMEZONE: z
    .string()
    .default("America/Los_Angeles")
    .transform((value) => value.trim())
    .refine((value) => US_TIME_ZONES.has(value), {
      message:
        "CLINIC_TIMEZONE must be a US IANA zone such as America/Los_Angeles or America/New_York",
    }),
});

const US_TIME_ZONES = new Set([
  "America/New_York",
  "America/Detroit",
  "America/Kentucky/Louisville",
  "America/Indiana/Indianapolis",
  "America/Chicago",
  "America/Denver",
  "America/Boise",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "America/Juneau",
  "America/Adak",
  "Pacific/Honolulu",
  "America/Puerto_Rico",
]);

export const env = envSchema.parse(process.env);

export function synthflowWebhookUrls(baseUrl = env.PUBLIC_API_URL) {
  const root = baseUrl.replace(/\/$/, "");
  return {
    inbound: `${root}/api/webhooks/synthflow/inbound`,
    data: `${root}/api/webhooks/synthflow/data`,
    bookAction: `${root}/api/webhooks/synthflow/actions/book`,
    availabilityAction: `${root}/api/webhooks/synthflow/actions/availability`,
    checkAppointmentAction: `${root}/api/webhooks/synthflow/actions/check-appointment`,
    verifyOtpAction: `${root}/api/webhooks/synthflow/actions/verify-otp`,
    recordsSmsAction: `${root}/api/webhooks/synthflow/actions/records-sms`,
    offerRecordsUploadAction: `${root}/api/webhooks/synthflow/actions/offer-records-upload`,
    reportEmergencyAction: `${root}/api/webhooks/synthflow/actions/report-emergency`,
    clinicInfoAction: `${root}/api/webhooks/synthflow/actions/clinic-info`,
    requestManageOtpAction: `${root}/api/webhooks/synthflow/actions/request-manage-otp`,
    resendManageOtpAction: `${root}/api/webhooks/synthflow/actions/resend-manage-otp`,
    verifyManageOtpAction: `${root}/api/webhooks/synthflow/actions/verify-manage-otp`,
    listManageAppointmentsAction: `${root}/api/webhooks/synthflow/actions/list-manage-appointments`,
    listManageSlotsAction: `${root}/api/webhooks/synthflow/actions/list-manage-slots`,
    rescheduleManageAction: `${root}/api/webhooks/synthflow/actions/reschedule-manage`,
    cancelManageAction: `${root}/api/webhooks/synthflow/actions/cancel-manage`,
  };
}

import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  Copy,
  PhoneIncoming,
  PhoneOutgoing,
} from "lucide-react";
import { CallRecordingPlayer } from "@/components/doctor/CallRecordingPlayer";
import { CallTranscriptChat } from "@/components/doctor/CallTranscriptChat";
import {
  Badge,
  EmptyNote,
  Panel,
  SectionLabel,
} from "@/components/ui/primitives";
import {
  doctorVoiceCallsApi,
  formatApiError,
  type DoctorVoiceCallDetail,
} from "@/lib/api";

export const Route = createFileRoute("/doctor/voice-calls/$callId")({
  head: () => ({
    meta: [{ title: "Call details — Doctor" }],
  }),
  component: DoctorCallDetailsPage,
});

function formatWhen(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatDuration(seconds: number | null) {
  if (seconds == null || Number.isNaN(seconds)) return "—";
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
}

function statusTone(status: string): "success" | "warning" | "destructive" | "muted" | "primary" {
  switch (status) {
    case "COMPLETED":
      return "success";
    case "FAILED":
      return "destructive";
    case "CANCELLED":
      return "warning";
    case "IN_PROGRESS":
    case "RINGING":
      return "primary";
    default:
      return "muted";
  }
}

function MetaRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-slate-100 py-3 last:border-b-0">
      <span className="shrink-0 text-[12px] font-medium text-slate-500">{label}</span>
      <span
        className={`min-w-0 text-right text-[13px] font-semibold text-slate-800 ${mono ? "break-all font-mono text-[12px]" : ""}`}
      >
        {value}
      </span>
    </div>
  );
}

function DetailCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-[13.5px] font-semibold text-slate-800">{value}</p>
    </div>
  );
}

function DoctorCallDetailsPage() {
  const { callId } = Route.useParams();
  const [detail, setDetail] = useState<DoctorVoiceCallDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    void doctorVoiceCallsApi
      .get(callId)
      .then((result) => {
        if (!cancelled) setDetail(result.call);
      })
      .catch((err) => {
        if (!cancelled) setError(formatApiError(err, "Unable to load call details."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [callId]);

  async function copyCallId() {
    const value = detail?.synthflowCallId || detail?.id;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  if (loading) return <EmptyNote>Loading call details…</EmptyNote>;
  if (error) {
    return (
      <div className="space-y-4">
        <Link to="/doctor/voice-calls" className="inline-flex items-center gap-2 text-sm font-semibold text-blue-700">
          <ArrowLeft className="size-4" />
          Back to Call History
        </Link>
        <p className="text-sm text-destructive">{error}</p>
      </div>
    );
  }
  if (!detail) return <EmptyNote>Call not found.</EmptyNote>;

  const isInbound = detail.direction !== "OUTBOUND";
  const patientName = detail.callerName || detail.patientName || "Unknown caller";
  const whenLabel = formatWhen(detail.endedAt || detail.startedAt || detail.createdAt);
  const hasRecording = Boolean(detail.hasRecording || detail.recordingUrl);
  const hasTranscript = Boolean(detail.transcript?.trim());
  const appointmentRef = detail.appointment?.reference || detail.appointmentReference;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-3">
          <Link
            to="/doctor/voice-calls"
            className="inline-flex items-center gap-2 text-[13px] font-semibold text-blue-700 transition hover:text-blue-800"
          >
            <ArrowLeft className="size-4" />
            Back to Call History
          </Link>

          <div className="flex flex-wrap items-center gap-3">
            <div
              className={`grid size-11 place-items-center rounded-2xl ring-1 ${
                detail.isEmergency
                  ? "bg-red-50 text-red-700 ring-red-100"
                  : "bg-emerald-50 text-emerald-700 ring-emerald-100"
              }`}
            >
              {detail.isEmergency ? (
                <AlertTriangle className="size-5" />
              ) : isInbound ? (
                <PhoneIncoming className="size-5" />
              ) : (
                <PhoneOutgoing className="size-5" />
              )}
            </div>
            <div className="min-w-0">
              <h1 className="font-jakarta text-2xl font-bold tracking-tight text-slate-900">
                {isInbound ? "Inbound Call" : "Outbound Call"}
              </h1>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-slate-500">
                <CalendarDays className="size-3.5" />
                {whenLabel}
              </p>
            </div>
          </div>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-2">
          {detail.isEmergency ? <Badge tone="destructive">Emergency</Badge> : null}
          <Badge tone={statusTone(detail.status)} dot>
            {detail.status.replaceAll("_", " ")}
          </Badge>
        </div>
      </div>

      {detail.isEmergency ? (
        <Panel className="border border-red-200 bg-red-50/40 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle className="size-4 text-red-700" />
            <SectionLabel className="text-red-800">Emergency escalation</SectionLabel>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <DetailCard label="Emergency reason" value={detail.emergencyReason || "—"} />
            <DetailCard
              label="Alert status"
              value={detail.emergencyAlertLabel || detail.emergencyStatus || "—"}
            />
            <DetailCard
              label="Call outcome"
              value={detail.status.replaceAll("_", " ")}
            />
            <DetailCard
              label="Emergency number"
              value={detail.emergencyNumber || "911"}
            />
          </div>
        </Panel>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[320px_minmax(0,1fr)]">
        <Panel className="h-fit border border-sky-100 p-5">
          <SectionLabel>Call details</SectionLabel>
          <div className="mt-3">
            <MetaRow label="Patient" value={patientName} />
            <MetaRow label="Phone" value={detail.fromNumber || "—"} mono />
            <MetaRow label="Clinic line" value={detail.toNumber || "—"} mono />
            <MetaRow label="Duration" value={formatDuration(detail.durationSeconds)} />
            <MetaRow label="Direction" value={detail.direction} />
            <MetaRow label="Status" value={detail.status.replaceAll("_", " ")} />
            <MetaRow label="Started" value={formatWhen(detail.startedAt)} />
            <MetaRow label="Ended" value={formatWhen(detail.endedAt)} />
            <MetaRow label="End reason" value={detail.endCallReason || "—"} />
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 py-3">
              <span className="shrink-0 text-[12px] font-medium text-slate-500">Call ID</span>
              <div className="min-w-0 text-right">
                <p className="break-all font-mono text-[11.5px] font-semibold text-slate-800">
                  {detail.synthflowCallId || detail.id}
                </p>
                <button
                  type="button"
                  onClick={() => void copyCallId()}
                  className="mt-1 inline-flex items-center gap-1 text-[11.5px] font-semibold text-blue-700 hover:underline"
                >
                  <Copy className="size-3" />
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
            {detail.patientId ? (
              <div className="pt-3">
                <Link
                  to="/doctor/patients/$patientId"
                  params={{ patientId: detail.patientId }}
                  className="text-[13px] font-semibold text-blue-700 hover:underline"
                >
                  Open patient file
                </Link>
              </div>
            ) : null}
          </div>
        </Panel>

        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            <span
              className={`rounded-full px-3 py-1 text-[11.5px] font-bold uppercase tracking-wide ${
                hasTranscript
                  ? "bg-teal-50 text-teal-800 ring-1 ring-teal-100"
                  : "bg-slate-100 text-slate-500 ring-1 ring-slate-200"
              }`}
            >
              Transcript {hasTranscript ? "available" : "unavailable"}
            </span>
            <span
              className={`rounded-full px-3 py-1 text-[11.5px] font-bold uppercase tracking-wide ${
                hasRecording
                  ? "bg-teal-50 text-teal-800 ring-1 ring-teal-100"
                  : "bg-slate-100 text-slate-500 ring-1 ring-slate-200"
              }`}
            >
              Recording {hasRecording ? "available" : "unavailable"}
            </span>
          </div>

          <CallRecordingPlayer callId={detail.id} hasRecording={hasRecording} />

          <Panel className="border border-sky-100 p-5">
            <SectionLabel>Call summary</SectionLabel>
            <p className="mt-3 whitespace-pre-wrap text-[14px] leading-relaxed text-slate-700">
              {detail.summary?.trim() || "No summary available for this call."}
            </p>
          </Panel>

          <Panel className="border border-sky-100 p-5">
            <SectionLabel>Appointment booked</SectionLabel>
            {appointmentRef ? (
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
                <DetailCard
                  label="Reference"
                  value={appointmentRef}
                />
                <DetailCard
                  label="When"
                  value={
                    detail.appointment
                      ? `${detail.appointment.date} · ${detail.appointment.time}`
                      : detail.appointmentDate
                        ? `${detail.appointmentDate} · ${detail.appointmentTime}`
                        : "—"
                  }
                />
                <DetailCard
                  label="Reason"
                  value={detail.appointment?.reason || detail.appointmentReason || "—"}
                />
                <DetailCard
                  label="Status"
                  value={detail.appointment?.status || detail.appointmentStatus || "—"}
                />
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">
                No appointment was booked during this call.
              </p>
            )}
          </Panel>

          <Panel className="border border-sky-100 p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <SectionLabel>Conversation</SectionLabel>
              <p className="text-[12px] text-muted-foreground">
                Chat-style transcript from the AI receptionist call
              </p>
            </div>
            <CallTranscriptChat transcript={detail.transcript || ""} />
          </Panel>
        </div>
      </div>
    </div>
  );
}

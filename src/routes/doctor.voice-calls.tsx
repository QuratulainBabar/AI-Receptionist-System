import { createFileRoute, Link, Outlet, useMatches } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Headphones, RefreshCw, Search } from "lucide-react";
import {
  Badge,
  Button,
  EmptyNote,
  PageHeader,
  Panel,
  SectionLabel,
} from "@/components/ui/primitives";
import {
  doctorVoiceCallsApi,
  formatApiError,
  type DoctorVoiceCall,
} from "@/lib/api";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/doctor/voice-calls")({
  head: () => ({
    meta: [{ title: "Call History — Doctor" }],
  }),
  component: CallHistoryLayout,
});

function CallHistoryLayout() {
  const matches = useMatches();
  const isDetail = matches.some((match) => match.routeId === "/doctor/voice-calls/$callId");
  if (isDetail) return <Outlet />;
  return <DoctorCallHistoryPage />;
}

function formatWhen(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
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

function DoctorCallHistoryPage() {
  const [calls, setCalls] = useState<DoctorVoiceCall[]>([]);
  const [q, setQ] = useState("");
  const [appliedQ, setAppliedQ] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  async function load(nextQ = appliedQ) {
    setLoading(true);
    setError("");
    try {
      const result = await doctorVoiceCallsApi.list({ q: nextQ || undefined, limit: 100 });
      setCalls(result.calls);
    } catch (err) {
      setError(formatApiError(err, "Unable to load call history."));
    } finally {
      setLoading(false);
    }
  }

  async function syncHistory() {
    setSyncing(true);
    setError("");
    setMessage("");
    try {
      const result = await doctorVoiceCallsApi.sync();
      setMessage(result.message || "Call history synced from Synthflow.");
      await load(appliedQ);
    } catch (err) {
      setError(formatApiError(err, "Unable to sync calls from Synthflow."));
    } finally {
      setSyncing(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <>
      <PageHeader
        eyebrow="Clinic"
        title="Call History"
        description="AI receptionist calls from Synthflow — recordings, transcripts, summaries, and bookings."
        actions={
          <Button onClick={() => void syncHistory()} disabled={syncing || loading}>
            <RefreshCw className={cn("size-4", syncing && "animate-spin")} />
            {syncing ? "Syncing…" : "Sync from Synthflow"}
          </Button>
        }
      />

      {error ? (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}
      {message ? (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {message}
        </div>
      ) : null}

      <Panel className="mb-5 border border-sky-100 bg-sky-50/40 p-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              strokeWidth={2}
            />
            <input
              type="text"
              placeholder="Search patient, phone, summary, or appointment reference…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setAppliedQ(q);
                  void load(q);
                }
              }}
              className="h-12 w-full rounded-xl border border-sky-200/80 bg-white pl-11 pr-4 text-[13.5px] text-foreground placeholder:text-muted-foreground/60 outline-none focus:ring-2 focus:ring-blue-500/25"
            />
          </div>
          <Button
            type="button"
            onClick={() => {
              setAppliedQ(q);
              void load(q);
            }}
          >
            Search
          </Button>
        </div>
      </Panel>

      {loading && !calls.length ? (
        <EmptyNote>Loading call history…</EmptyNote>
      ) : !calls.length ? (
        <EmptyNote>
          No AI receptionist calls yet. New Synthflow calls appear here automatically. Use Sync from
          Synthflow to import earlier call records when available.
        </EmptyNote>
      ) : (
        <Panel className="overflow-hidden border border-sky-100 p-0">
          <div className="table-scroll">
            <table className="w-full min-w-[1180px]">
              <thead>
                <tr className="border-b border-sky-100 bg-gradient-to-r from-sky-50 to-blue-50/40">
                  <th className="px-5 py-3.5 text-left">
                    <SectionLabel className="text-[10.5px]">Date & time</SectionLabel>
                  </th>
                  <th className="px-3 py-3.5 text-left">
                    <SectionLabel className="text-[10.5px]">Patient</SectionLabel>
                  </th>
                  <th className="px-3 py-3.5 text-left">
                    <SectionLabel className="text-[10.5px]">Phone</SectionLabel>
                  </th>
                  <th className="px-3 py-3.5 text-left">
                    <SectionLabel className="text-[10.5px]">Duration</SectionLabel>
                  </th>
                  <th className="px-3 py-3.5 text-left">
                    <SectionLabel className="text-[10.5px]">Status</SectionLabel>
                  </th>
                  <th className="px-3 py-3.5 text-left">
                    <SectionLabel className="text-[10.5px]">Emergency</SectionLabel>
                  </th>
                  <th className="px-3 py-3.5 text-left">
                    <SectionLabel className="text-[10.5px]">Recording</SectionLabel>
                  </th>
                  <th className="px-3 py-3.5 text-left">
                    <SectionLabel className="text-[10.5px]">Appointment</SectionLabel>
                  </th>
                  <th className="w-[1%] whitespace-nowrap px-5 py-3.5 text-right">
                    <SectionLabel className="text-[10.5px]">Actions</SectionLabel>
                  </th>
                </tr>
              </thead>
              <tbody>
                {calls.map((call) => {
                  const displayName = call.callerName || call.patientName;
                  const isEmergency = Boolean(call.isEmergency);
                  return (
                    <tr
                      key={call.id}
                      className={`border-b border-slate-100 transition-colors hover:bg-sky-50/40 ${
                        isEmergency ? "bg-red-50/30" : ""
                      }`}
                    >
                      <td className="whitespace-nowrap px-5 py-4 align-middle text-[13px] font-semibold text-foreground">
                        {formatWhen(call.endedAt || call.startedAt || call.createdAt)}
                      </td>
                      <td className="px-3 py-4 align-middle">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-[13.5px] font-semibold text-foreground">
                            {displayName || "Unknown caller"}
                          </p>
                          {isEmergency ? (
                            <Badge tone="destructive">Emergency</Badge>
                          ) : null}
                        </div>
                        {call.patientReference ? (
                          <p className="mt-0.5 font-mono text-[11.5px] text-muted-foreground">
                            {call.patientReference}
                          </p>
                        ) : null}
                        {isEmergency && call.emergencyReason ? (
                          <p className="mt-1 max-w-[240px] truncate text-[12px] font-medium text-red-700">
                            {call.emergencyReason}
                          </p>
                        ) : call.summary ? (
                          <p className="mt-1 max-w-[220px] truncate text-[12px] text-muted-foreground">
                            {call.summary}
                          </p>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-3 py-4 align-middle font-mono text-[12.5px] text-slate-700">
                        {call.fromNumber || "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-4 align-middle text-[13px] text-muted-foreground">
                        {formatDuration(call.durationSeconds)}
                      </td>
                      <td className="px-3 py-4 align-middle">
                        <Badge tone={statusTone(call.status)} dot>
                          {call.status.replaceAll("_", " ")}
                        </Badge>
                      </td>
                      <td className="px-3 py-4 align-middle">
                        {isEmergency ? (
                          <div className="space-y-1">
                            <Badge
                              tone={
                                call.emergencyStatus === "NOTIFIED"
                                  ? "success"
                                  : call.emergencyStatus === "NOTIFICATION_FAILED"
                                    ? "destructive"
                                    : "warning"
                              }
                              dot
                            >
                              {call.emergencyAlertLabel || call.emergencyStatus || "Emergency"}
                            </Badge>
                            <p className="text-[11.5px] text-muted-foreground">
                              Outcome: {call.status.replaceAll("_", " ").toLowerCase()}
                            </p>
                          </div>
                        ) : (
                          <span className="text-[12.5px] text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-4 align-middle">
                        {call.hasRecording ? (
                          <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-blue-700">
                            <Headphones className="size-3.5" />
                            Available
                          </span>
                        ) : (
                          <span className="text-[12.5px] text-muted-foreground">Unavailable</span>
                        )}
                      </td>
                      <td className="px-3 py-4 align-middle">
                        {call.appointmentReference ? (
                          <div>
                            <p className="text-[13px] font-semibold text-foreground">
                              {call.appointmentReference}
                            </p>
                            {call.appointmentDate ? (
                              <p className="mt-0.5 text-[12px] text-muted-foreground">
                                {call.appointmentDate} · {call.appointmentTime}
                              </p>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-[12.5px] text-muted-foreground">No booking</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-5 py-4 align-middle text-right">
                        <Link
                          to="/doctor/voice-calls/$callId"
                          params={{ callId: call.id }}
                          className="inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full border border-sky-200 bg-white px-3.5 text-[12px] font-semibold text-blue-800 shadow-sm transition hover:border-blue-300 hover:bg-sky-50"
                        >
                          View details
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  );
}

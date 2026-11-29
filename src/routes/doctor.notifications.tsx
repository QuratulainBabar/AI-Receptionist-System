import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Badge, EmptyNote, PageHeader, Panel, SectionLabel } from "@/components/ui/primitives";
import {
  doctorNotificationsApi,
  formatApiError,
  notifyDoctorNotificationsUpdated,
  type ApiDoctorNotification,
} from "@/lib/api";

export const Route = createFileRoute("/doctor/notifications")({
  head: () => ({
    meta: [
      { title: "Notifications — AI Receptionist" },
      {
        name: "description",
        content: "New bookings, reschedules, cancellations, report uploads, and emergency alerts.",
      },
      { property: "og:title", content: "Notifications — AI Receptionist" },
      {
        property: "og:description",
        content: "Stay on top of schedule changes, patient uploads, and emergency escalations.",
      },
    ],
  }),
  component: DoctorNotifications,
});

const kindTone: Record<ApiDoctorNotification["kind"], "success" | "warning" | "destructive"> = {
  new: "success",
  changed: "warning",
  cancelled: "destructive",
  emergency: "destructive",
};

const kindLabel: Record<ApiDoctorNotification["kind"], string> = {
  new: "New",
  changed: "Changed",
  cancelled: "Cancelled",
  emergency: "Emergency Alert",
};

function isEmergencyNotification(note: ApiDoctorNotification) {
  return note.kind === "emergency" || note.eventType === "emergency";
}

function alertStatusTone(
  status: string | undefined,
): "success" | "warning" | "destructive" | "muted" {
  switch (status) {
    case "NOTIFIED":
      return "success";
    case "NOTIFICATION_FAILED":
      return "destructive";
    case "DETECTED":
      return "warning";
    default:
      return "muted";
  }
}

function DoctorNotifications() {
  const [notifications, setNotifications] = useState<ApiDoctorNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function loadAndMarkRead() {
      try {
        const result = await doctorNotificationsApi.list();
        if (cancelled) return;
        setNotifications(result.notifications);

        const hadUnread = result.notifications.some((note) => note.unread);
        if (hadUnread) {
          await doctorNotificationsApi.markAllRead();
          if (cancelled) return;
          setNotifications((prev) => prev.map((note) => ({ ...note, unread: false })));
          notifyDoctorNotificationsUpdated();
        }
      } catch (err) {
        if (!cancelled) setError(formatApiError(err, "Unable to load notifications."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadAndMarkRead();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <PageHeader
        eyebrow="Doctor"
        title="Notifications"
        description="Appointment alerts and emergency escalations from the receptionist."
      />

      {error ? <p className="mb-4 text-sm text-destructive">{error}</p> : null}

      {loading ? (
        <EmptyNote>Loading notifications…</EmptyNote>
      ) : notifications.length === 0 ? (
        <EmptyNote>No notifications yet. New bookings and patient uploads will appear here.</EmptyNote>
      ) : (
        <div className="space-y-3">
          {notifications.map((note) => {
            const emergency = isEmergencyNotification(note);
            const emergencyData = note.emergency;
            return (
              <Panel
                key={note.id}
                className={`p-4 ${
                  emergency
                    ? "border border-red-200 bg-red-50/40 ring-1 ring-red-100"
                    : note.unread
                      ? "ring-1 ring-primary/20"
                      : ""
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {emergency ? (
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-red-700">
                          <AlertTriangle className="size-3.5" />
                          Emergency Alert
                        </span>
                      ) : (
                        <SectionLabel>{kindLabel[note.kind]}</SectionLabel>
                      )}
                    </div>
                    <p className="mt-1 truncate text-sm font-semibold">{note.title}</p>
                    {emergency && emergencyData ? (
                      <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            Patient
                          </p>
                          <p className="mt-0.5 font-semibold text-slate-800">
                            {emergencyData.patientName || "Unknown caller"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            Phone
                          </p>
                          <p className="mt-0.5 font-mono text-[13px] font-semibold text-slate-800">
                            {emergencyData.phone || "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            Call time
                          </p>
                          <p className="mt-0.5 font-semibold text-slate-800">
                            {emergencyData.callTime || note.time}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            Emergency number
                          </p>
                          <p className="mt-0.5 font-semibold text-slate-800">
                            {emergencyData.emergencyNumber || "911"}
                          </p>
                        </div>
                        <div className="sm:col-span-2">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            Emergency reason
                          </p>
                          <p className="mt-0.5 text-slate-800">
                            {emergencyData.reason || note.detail}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-1 text-sm text-muted-foreground">{note.detail}</p>
                    )}
                    <p className="mt-2 font-mono text-[10px] text-muted-foreground">{note.time}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <Badge tone={kindTone[note.kind]}>
                      {emergency ? "Emergency Alert" : kindLabel[note.kind]}
                    </Badge>
                    {emergency && emergencyData ? (
                      <Badge tone={alertStatusTone(emergencyData.status)} dot>
                        {emergencyData.alertStatusLabel || emergencyData.status}
                      </Badge>
                    ) : null}
                    {note.unread ? (
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-primary">
                        Unread
                      </span>
                    ) : (
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Read
                      </span>
                    )}
                  </div>
                </div>
              </Panel>
            );
          })}
        </div>
      )}
    </>
  );
}

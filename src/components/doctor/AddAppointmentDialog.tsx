import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  EmptyNote,
  Field,
  Input,
  Panel,
  SectionLabel,
  Textarea,
} from "@/components/ui/primitives";
import {
  doctorAppointmentsApi,
  formatApiError,
  type ApiAppointment,
  type ApiDoctorSlot,
} from "@/lib/api";
import { statusTone } from "@/lib/mock-data";

const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;

type FormState = {
  fullName: string;
  phone: string;
  email: string;
  age: string;
  bloodGroup: string;
  reason: string;
  notes: string;
  status: "confirmed" | "pending";
};

const emptyForm = (): FormState => ({
  fullName: "",
  phone: "",
  email: "",
  age: "",
  bloodGroup: "",
  reason: "",
  notes: "",
  status: "confirmed",
});

const selectClassName =
  "h-12 w-full rounded-xl border-2 border-transparent bg-input-fill px-4 text-[13.5px] outline-none focus-visible:border-blue-500/30 focus-visible:ring-4 focus-visible:ring-blue-500/10";

function isValidEmail(value: string) {
  if (!value) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function AddAppointmentDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (
    appointment: ApiAppointment,
    message: string,
    meta?: { emailSent?: boolean; emailError?: string | null },
  ) => void;
}) {
  const [form, setForm] = useState<FormState>(emptyForm);
  const [slots, setSlots] = useState<ApiDoctorSlot[]>([]);
  const [date, setDate] = useState("");
  const [slotId, setSlotId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void doctorAppointmentsApi
      .listAvailableSlots()
      .then((result) => {
        if (cancelled) return;
        const open = result.slots.filter(
          (slot) => !slot.isBooked && new Date(slot.startsAt).getTime() > Date.now(),
        );
        setSlots(open);
        const firstDate = open[0]?.date ?? "";
        setDate(firstDate);
        setSlotId(open.find((slot) => slot.date === firstDate)?.id ?? "");
      })
      .catch((err) => {
        if (!cancelled) setError(formatApiError(err, "Unable to load available time slots."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const dates = useMemo(() => [...new Set(slots.map((slot) => slot.date))], [slots]);
  const times = useMemo(() => slots.filter((slot) => slot.date === date), [slots, date]);

  function setField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function chooseDate(nextDate: string) {
    setDate(nextDate);
    setSlotId(slots.find((slot) => slot.date === nextDate)?.id ?? "");
  }

  function validate(): string | null {
    const fullName = form.fullName.trim().replace(/\s+/g, " ");
    if (fullName.length < 2) return "Patient name is required.";
    const digits = form.phone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      return "Phone number must contain 10 to 15 digits.";
    }
    if (!isValidEmail(form.email.trim())) return "Enter a valid email address.";
    const age = Number(form.age.trim());
    if (!form.age.trim() || !Number.isInteger(age) || age < 1 || age > 130) {
      return "Enter a valid age between 1 and 130.";
    }
    if (!(BLOOD_GROUPS as readonly string[]).includes(form.bloodGroup)) {
      return "Select a blood group.";
    }
    if (!slotId) return "Select an available date and time slot.";
    if (!form.reason.trim()) return "Appointment reason is required.";
    return null;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }

    setSaving(true);
    setError("");
    try {
      const result = await doctorAppointmentsApi.create({
        fullName: form.fullName.trim().replace(/\s+/g, " "),
        phone: form.phone.trim(),
        email: form.email.trim() || undefined,
        age: Number(form.age.trim()),
        bloodGroup: form.bloodGroup,
        slotId,
        reason: form.reason.trim(),
        notes: form.notes.trim() || undefined,
        status: form.status,
      });
      onCreated(
        result.appointment,
        result.message || `Appointment ${result.appointment.reference} created.`,
        { emailSent: result.emailSent, emailError: result.emailError },
      );
    } catch (err) {
      setError(formatApiError(err, "Unable to create the appointment."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-foreground/35 p-3 sm:p-4">
      <Panel className="my-4 w-full max-w-xl space-y-0 p-0 sm:my-6">
        <div className="flex items-start justify-between gap-3 border-b border-sky-100 px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <SectionLabel>Manual booking</SectionLabel>
            <h2 className="mt-1 text-lg font-bold text-foreground">Add Appointment</h2>
            <p className="mt-1 text-[13px] text-muted-foreground">
              Book a visit from open availability. Already booked times are hidden.
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} type="button">
            Close
          </Button>
        </div>

        <form onSubmit={(e) => void submit(e)} className="space-y-4 px-4 py-5 sm:px-5">
          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Patient name">
              <Input
                value={form.fullName}
                onChange={(e) => setField("fullName", e.target.value)}
                placeholder="Enter patient name"
                autoFocus
                required
              />
            </Field>
            <Field label="Phone number">
              <Input
                value={form.phone}
                onChange={(e) => setField("phone", e.target.value)}
                placeholder="Enter phone number"
                inputMode="tel"
                required
              />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Email">
              <Input
                type="email"
                value={form.email}
                onChange={(e) => setField("email", e.target.value)}
                placeholder="Enter email address"
              />
            </Field>
            <Field label="Age">
              <Input
                value={form.age}
                onChange={(e) => setField("age", e.target.value.replace(/[^\d]/g, "").slice(0, 3))}
                placeholder="Enter age"
                inputMode="numeric"
                required
              />
            </Field>
          </div>

          <Field label="Blood group">
            <select
              className={selectClassName}
              value={form.bloodGroup}
              onChange={(e) => setField("bloodGroup", e.target.value)}
              required
            >
              <option value="">Select blood group</option>
              {BLOOD_GROUPS.map((group) => (
                <option key={group} value={group}>
                  {group}
                </option>
              ))}
            </select>
          </Field>

          {loading ? (
            <EmptyNote>Loading available time slots…</EmptyNote>
          ) : slots.length === 0 ? (
            <EmptyNote>
              No open times available. Add availability first, then book a manual appointment.
            </EmptyNote>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Appointment date">
                <select
                  className={selectClassName}
                  value={date}
                  onChange={(e) => chooseDate(e.target.value)}
                  required
                >
                  {dates.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Available time slots">
                <select
                  className={selectClassName}
                  value={slotId}
                  onChange={(e) => setSlotId(e.target.value)}
                  required
                >
                  {times.length === 0 ? (
                    <option value="">No times on this date</option>
                  ) : (
                    times.map((slot) => (
                      <option key={slot.id} value={slot.id}>
                        {slot.time}
                      </option>
                    ))
                  )}
                </select>
              </Field>
            </div>
          )}

          <Field label="Appointment reason">
            <Input
              value={form.reason}
              onChange={(e) => setField("reason", e.target.value)}
              placeholder="Enter appointment reason"
              required
            />
          </Field>

          <Field label="Notes">
            <Textarea
              rows={3}
              value={form.notes}
              onChange={(e) => setField("notes", e.target.value)}
              placeholder="Enter internal notes (optional)"
            />
          </Field>

          <Field label="Appointment status">
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { value: "confirmed", label: "Confirmed" },
                  { value: "pending", label: "Pending" },
                ] as const
              ).map((option) => {
                const selected = form.status === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setField("status", option.value)}
                    className={
                      selected
                        ? "rounded-full ring-2 ring-blue-500/40 ring-offset-2"
                        : "rounded-full opacity-80 transition hover:opacity-100"
                    }
                    aria-pressed={selected}
                  >
                    <Badge tone={statusTone[option.value]} dot>
                      {option.label}
                    </Badge>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[12px] text-muted-foreground">
              Confirmed visits notify the patient. Pending visits wait for clinic confirmation.
            </p>
          </Field>

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-sky-100 pt-4">
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || loading || slots.length === 0 || !slotId}>
              {saving ? "Booking…" : "Book Appointment"}
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  );
}

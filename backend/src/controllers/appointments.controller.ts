import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import * as appointmentsService from "../services/appointments.service.js";
import * as appointmentInvoicesService from "../services/appointment-invoices.service.js";
import * as doctorAvailabilityService from "../services/doctor-availability.service.js";
import { AppError } from "../utils/AppError.js";

const createBodySchema = z.object({
  doctorId: z.string().min(1),
  slotId: z.string().min(1),
  reason: z.string().trim().max(1000).optional(),
});

const manualCreateBodySchema = z.object({
  fullName: z.string().trim().min(2, "Patient name is required").max(120),
  phone: z
    .string()
    .trim()
    .min(1, "Phone number is required")
    .max(32)
    .refine((value) => /^[+\d\s().-]+$/.test(value), "Enter a valid phone number")
    .refine((value) => {
      const digits = value.replace(/\D/g, "");
      return digits.length >= 10 && digits.length <= 15;
    }, "Phone number must contain 10 to 15 digits"),
  email: z
    .union([z.literal(""), z.string().trim().email("Enter a valid email address").max(254)])
    .optional(),
  age: z.coerce
    .number({ invalid_type_error: "Age is required" })
    .int("Age must be a whole number")
    .min(1, "Enter a valid age")
    .max(130, "Enter a valid age"),
  bloodGroup: z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"], {
    errorMap: () => ({ message: "Select a blood group" }),
  }),
  slotId: z.string().trim().min(1),
  reason: z.string().trim().min(1, "Appointment reason is required").max(1000),
  notes: z.string().trim().max(2000).optional(),
  status: z.enum(["confirmed", "pending"]).default("confirmed"),
});

const statusBodySchema = z.object({
  status: z.enum(["confirmed", "pending", "completed", "cancelled"]),
});

const followUpBodySchema = z.object({
  slotId: z.string().min(1),
  reason: z.string().trim().max(1000).optional(),
  mode: z.enum(["In clinic", "Video call"]).optional(),
});

const rescheduleBodySchema = z.object({
  slotId: z.string().min(1),
});

export async function create(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const body = createBodySchema.parse(req.body);
    const appointment = await appointmentsService.createAppointment({
      patientId: req.user.sub,
      doctorId: body.doctorId,
      slotId: body.slotId,
      reason: body.reason,
    });
    res.status(201).json({ success: true, appointment });
  } catch (error) {
    next(error);
  }
}

export async function list(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointments = await appointmentsService.listAppointmentsForPatient(req.user.sub);
    res.json({ success: true, appointments });
  } catch (error) {
    next(error);
  }
}

export async function getOne(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointmentId = String(req.params.appointmentId);
    const appointment = await appointmentsService.getAppointmentForPatient(appointmentId, req.user.sub);
    res.json({ success: true, appointment });
  } catch (error) {
    next(error);
  }
}

export async function createManualForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const body = manualCreateBodySchema.parse(req.body ?? {});
    const appointment = await appointmentsService.createAppointment({
      doctorId: req.user.sub,
      slotId: body.slotId,
      reason: body.reason,
      manualPatient: {
        fullName: body.fullName,
        phone: body.phone,
        age: body.age,
        bloodGroup: body.bloodGroup,
        ...(body.email ? { email: body.email } : {}),
      },
      manualStatus: body.status === "pending" ? "PENDING" : "CONFIRMED",
      notes: body.notes,
    });

    const emailResult = await appointmentsService.sendManualAppointmentConfirmationEmail(
      appointment.id,
    );

    let message = `Appointment ${appointment.reference} created manually for ${appointment.patientName}.`;
    let emailError: string | null = null;
    if (emailResult.sent && emailResult.to) {
      message += ` Confirmation email sent to ${emailResult.to}.`;
    } else if (emailResult.attempted && emailResult.error) {
      emailError = `Confirmation email could not be sent${
        emailResult.to ? ` to ${emailResult.to}` : ""
      }: ${emailResult.error}`;
      message += " Appointment was saved; confirmation email failed to send.";
    } else if (emailResult.skippedReason) {
      message += ` ${emailResult.skippedReason}`;
    }

    res.status(201).json({
      success: true,
      appointment,
      message,
      emailSent: emailResult.sent,
      emailError,
    });
  } catch (error) {
    next(error);
  }
}

export async function listAvailableSlotsForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const from = typeof req.query.from === "string" ? req.query.from : undefined;
    const to = typeof req.query.to === "string" ? req.query.to : undefined;
    const slots = await doctorAvailabilityService.listSlotsForDoctor(req.user.sub, {
      from,
      to,
      includeBooked: false,
    });
    res.json({ success: true, slots, ...doctorAvailabilityService.clinicClock() });
  } catch (error) {
    next(error);
  }
}

export async function listForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointments = await appointmentsService.listAppointmentsForDoctor(req.user.sub);
    res.json({ success: true, appointments });
  } catch (error) {
    next(error);
  }
}

export async function getOneForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointmentId = String(req.params.appointmentId);
    const appointment = await appointmentsService.getAppointmentForDoctor(appointmentId, req.user.sub);
    res.json({ success: true, appointment });
  } catch (error) {
    next(error);
  }
}

export async function updateStatusForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointmentId = String(req.params.appointmentId);
    const body = statusBodySchema.parse(req.body ?? {});
    const appointment = await appointmentsService.updateAppointmentStatusForDoctor(
      appointmentId,
      req.user.sub,
      body.status,
    );
    res.json({ success: true, appointment, message: `Appointment marked as ${body.status}.` });
  } catch (error) {
    next(error);
  }
}

export async function previewInvoiceForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointmentId = String(req.params.appointmentId);
    const preview = await appointmentInvoicesService.previewInvoiceForDoctor(
      req.user.sub,
      appointmentId,
    );
    res.json({ success: true, preview });
  } catch (error) {
    next(error);
  }
}

export async function sendInvoiceForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointmentId = String(req.params.appointmentId);
    const result = await appointmentInvoicesService.sendInvoiceForDoctor(req.user.sub, appointmentId);
    const appointment = await appointmentsService.getAppointmentForDoctor(appointmentId, req.user.sub);
    res.json({
      success: true,
      appointment,
      message: result.message,
      paymentUrl: result.paymentUrl,
    });
  } catch (error) {
    next(error);
  }
}

export async function createFollowUpForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointmentId = String(req.params.appointmentId);
    const body = followUpBodySchema.parse(req.body ?? {});
    const result = await appointmentsService.createFollowUpAppointmentForDoctor({
      doctorUserId: req.user.sub,
      parentAppointmentId: appointmentId,
      slotId: body.slotId,
      reason: body.reason,
      mode: body.mode,
    });
    res.status(201).json({
      success: true,
      appointment: result.appointment,
      message: result.message,
    });
  } catch (error) {
    next(error);
  }
}

export async function rescheduleForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointmentId = String(req.params.appointmentId);
    const body = rescheduleBodySchema.parse(req.body ?? {});
    const appointment = await appointmentsService.rescheduleAppointmentForDoctor(
      appointmentId,
      req.user.sub,
      body.slotId,
    );
    res.json({
      success: true,
      appointment,
      message: "Appointment rescheduled.",
    });
  } catch (error) {
    next(error);
  }
}

export async function deleteForDoctor(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) {
      throw new AppError(401, "Authentication required");
    }
    const appointmentId = String(req.params.appointmentId);
    const deleted = await appointmentsService.deleteAppointmentForDoctor(
      appointmentId,
      req.user.sub,
    );
    res.json({
      success: true,
      deleted,
      message: `Appointment ${deleted.reference} deleted.`,
    });
  } catch (error) {
    next(error);
  }
}

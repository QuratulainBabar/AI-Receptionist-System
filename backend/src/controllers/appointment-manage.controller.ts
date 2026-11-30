import type { NextFunction, Request, Response } from "express";
import {
  appointmentManageCancelSchema,
  appointmentManageRequestOtpSchema,
  appointmentManageRescheduleSchema,
  appointmentManageResendOtpSchema,
  appointmentManageSessionSchema,
  appointmentManageSlotsSchema,
  appointmentManageVerifyOtpSchema,
} from "../utils/validation.js";
import * as manageOtp from "../services/appointment-manage-otp.service.js";
import * as manageAppointments from "../services/appointment-manage.service.js";

export async function requestOtp(req: Request, res: Response, next: NextFunction) {
  try {
    const body = appointmentManageRequestOtpSchema.parse(req.body);
    const result = await manageOtp.requestAppointmentManageOtp(body);
    res.json(result);
  } catch (error) {
    next(error);
  }
}

export async function verifyOtp(req: Request, res: Response, next: NextFunction) {
  try {
    const body = appointmentManageVerifyOtpSchema.parse(req.body);
    const result = await manageOtp.verifyAppointmentManageOtp(body);
    res.json(result);
  } catch (error) {
    next(error);
  }
}

export async function resendOtp(req: Request, res: Response, next: NextFunction) {
  try {
    const body = appointmentManageResendOtpSchema.parse(req.body);
    const result = await manageOtp.resendAppointmentManageOtp(body);
    res.json(result);
  } catch (error) {
    next(error);
  }
}

export async function listAppointments(req: Request, res: Response, next: NextFunction) {
  try {
    const body = appointmentManageSessionSchema.parse(req.body);
    const result = await manageAppointments.listManageAppointments(body);
    res.json(result);
  } catch (error) {
    next(error);
  }
}

export async function listAvailableSlots(req: Request, res: Response, next: NextFunction) {
  try {
    const body = appointmentManageSlotsSchema.parse(req.body);
    const result = await manageAppointments.listManageAvailableSlots(body);
    res.json(result);
  } catch (error) {
    next(error);
  }
}

export async function reschedule(req: Request, res: Response, next: NextFunction) {
  try {
    const body = appointmentManageRescheduleSchema.parse(req.body);
    const result = await manageAppointments.rescheduleManageAppointment(body);
    res.json(result);
  } catch (error) {
    next(error);
  }
}

export async function cancel(req: Request, res: Response, next: NextFunction) {
  try {
    const body = appointmentManageCancelSchema.parse(req.body);
    const result = await manageAppointments.cancelManageAppointment(body);
    res.json(result);
  } catch (error) {
    next(error);
  }
}

import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import {
  getDoctorSmsPreferences,
  updateDoctorSmsPreferences,
  type SmsPreferences,
} from "../services/doctor-sms-preferences.service.js";
import {
  getDoctorEmergencySettings,
  updateDoctorEmergencySettings,
} from "../services/doctor-emergency-settings.service.js";

const smsPreferencesSchema = z.object({
  appointmentReminders: z.boolean(),
  appointmentConfirmations: z.boolean(),
  invoiceLinks: z.boolean(),
  recordUploads: z.boolean(),
});

const emergencySettingsSchema = z.object({
  countryCode: z.string().trim().min(2).max(8),
  emergencyNumber: z.string().trim().min(1).max(20),
  alertRecipientUserId: z.string().trim().min(1).max(64),
});

export async function getSmsPreferences(req: Request, res: Response, next: NextFunction) {
  try {
    const preferences = await getDoctorSmsPreferences(req.user!.sub);
    res.json({ success: true, preferences });
  } catch (error) {
    next(error);
  }
}

export async function updateSmsPreferences(req: Request, res: Response, next: NextFunction) {
  try {
    const body = smsPreferencesSchema.parse(req.body) satisfies SmsPreferences;
    const preferences = await updateDoctorSmsPreferences(req.user!.sub, body);
    res.json({ success: true, preferences, message: "SMS notification settings saved." });
  } catch (error) {
    next(error);
  }
}

export async function getEmergencySettings(req: Request, res: Response, next: NextFunction) {
  try {
    const payload = await getDoctorEmergencySettings(req.user!.sub);
    res.json({ success: true, ...payload });
  } catch (error) {
    next(error);
  }
}

export async function updateEmergencySettings(req: Request, res: Response, next: NextFunction) {
  try {
    const body = emergencySettingsSchema.parse(req.body);
    const payload = await updateDoctorEmergencySettings(req.user!.sub, body);
    res.json({
      success: true,
      ...payload,
      message: "Emergency settings saved.",
    });
  } catch (error) {
    next(error);
  }
}

import { Router } from "express";
import * as appointmentManageController from "../controllers/appointment-manage.controller.js";

/**
 * Backend APIs for voice/phone cancel & reschedule (email OTP gate).
 * Synthflow action wiring is intentionally deferred.
 */
export const appointmentManageRouter = Router();

appointmentManageRouter.post("/request-otp", appointmentManageController.requestOtp);
appointmentManageRouter.post("/verify-otp", appointmentManageController.verifyOtp);
appointmentManageRouter.post("/resend-otp", appointmentManageController.resendOtp);
appointmentManageRouter.post("/appointments", appointmentManageController.listAppointments);
appointmentManageRouter.post("/available-slots", appointmentManageController.listAvailableSlots);
appointmentManageRouter.post("/reschedule", appointmentManageController.reschedule);
appointmentManageRouter.post("/cancel", appointmentManageController.cancel);

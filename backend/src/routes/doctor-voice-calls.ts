import { Router } from "express";
import { Role } from "@prisma/client";
import { authenticate, requireRole } from "../middleware/auth.js";
import {
  attachClinicContext,
  requireClinicPermission,
} from "../middleware/clinic-context.js";
import { requireDoctorReady } from "../middleware/enrollment.js";
import * as doctorVoiceCallsController from "../controllers/doctor-voice-calls.controller.js";

export const doctorVoiceCallsRouter = Router();

doctorVoiceCallsRouter.use(
  authenticate,
  requireRole(Role.DOCTOR, Role.CLINIC_STAFF),
  attachClinicContext,
  requireDoctorReady,
  requireClinicPermission("callTranscriptions"),
);

doctorVoiceCallsRouter.get("/", doctorVoiceCallsController.list);
doctorVoiceCallsRouter.post("/sync", doctorVoiceCallsController.syncFromSynthflow);
doctorVoiceCallsRouter.get("/:callId/recording", doctorVoiceCallsController.streamRecording);
doctorVoiceCallsRouter.get("/:callId", doctorVoiceCallsController.getOne);

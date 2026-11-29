import { Router, type NextFunction, type Request, type Response } from "express";
import { Role } from "@prisma/client";
import { authenticate, requireRole } from "../middleware/auth.js";
import { attachClinicContext } from "../middleware/clinic-context.js";
import { requireDoctorEnrollment } from "../middleware/enrollment.js";
import { AppError } from "../utils/AppError.js";
import * as clinicKnowledgeBaseController from "../controllers/clinic-knowledge-base.controller.js";

export const doctorClinicRouter = Router();

function requireClinicOwner(req: Request, _res: Response, next: NextFunction) {
  if (!req.clinicContext?.isOwner) {
    return next(new AppError(403, "Only the clinic doctor can manage the knowledge base."));
  }
  return next();
}

doctorClinicRouter.use(
  authenticate,
  requireRole(Role.DOCTOR, Role.CLINIC_STAFF),
  attachClinicContext,
  requireDoctorEnrollment,
  requireClinicOwner,
);

doctorClinicRouter.get("/knowledge-base", clinicKnowledgeBaseController.getKnowledgeBase);
doctorClinicRouter.put("/knowledge-base", clinicKnowledgeBaseController.updateKnowledgeBase);

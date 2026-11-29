import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import {
  getClinicKnowledgeBase,
  updateClinicKnowledgeBase,
  type ClinicType,
} from "../services/clinic-knowledge-base.service.js";
import { queueDirectorySync } from "../services/clinic-synthflow.service.js";

const clinicHourSchema = z.object({
  day: z.string().trim().min(3).max(20),
  closed: z.boolean(),
  openTime: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM 24-hour time"),
  closeTime: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM 24-hour time"),
});

const addressSchema = z.object({
  line1: z.string().max(200).optional().default(""),
  line2: z.string().max(200).optional().default(""),
  city: z.string().max(100).optional().default(""),
  state: z.string().max(100).optional().default(""),
  postalCode: z.string().max(32).optional().default(""),
  country: z.string().max(100).optional().default(""),
});

const nullableCoord = z
  .union([z.number(), z.null()])
  .optional()
  .transform((value) => (value === undefined ? null : value));

const updateSchema = z.object({
  clinicType: z.enum(["physical", "virtual", "both"]),
  clinicHours: z.array(clinicHourSchema).min(1).max(7),
  insuranceProviders: z.array(z.string().max(120)).max(50).default([]),
  address: addressSchema.optional().default({
    line1: "",
    line2: "",
    city: "",
    state: "",
    postalCode: "",
    country: "",
  }),
  latitude: nullableCoord,
  longitude: nullableCoord,
  directions: z.string().max(2000).optional().default(""),
  availableServices: z.array(z.string().max(120)).max(50).default([]),
});

export async function getKnowledgeBase(req: Request, res: Response, next: NextFunction) {
  try {
    const knowledgeBase = await getClinicKnowledgeBase(req.user!.sub);
    res.json({ success: true, knowledgeBase });
  } catch (error) {
    next(error);
  }
}

export async function updateKnowledgeBase(req: Request, res: Response, next: NextFunction) {
  try {
    const body = updateSchema.parse(req.body ?? {});
    const knowledgeBase = await updateClinicKnowledgeBase(req.user!.sub, {
      clinicType: body.clinicType as ClinicType,
      clinicHours: body.clinicHours,
      insuranceProviders: body.insuranceProviders,
      address: {
        line1: body.address.line1,
        line2: body.address.line2,
        city: body.address.city,
        state: body.address.state,
        postalCode: body.address.postalCode,
        country: body.address.country,
      },
      latitude: body.latitude,
      longitude: body.longitude,
      directions: body.directions,
      availableServices: body.availableServices,
    });
    queueDirectorySync("clinic-knowledge-base-save");
    res.json({
      success: true,
      knowledgeBase,
      message: "Clinic knowledge base saved.",
    });
  } catch (error) {
    next(error);
  }
}

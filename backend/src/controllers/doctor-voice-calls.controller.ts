import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../utils/AppError.js";
import * as doctorVoiceCallsService from "../services/doctor-voice-calls.service.js";

const listQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export async function list(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) throw new AppError(401, "Authentication required");
    const query = listQuerySchema.parse(req.query ?? {});
    const calls = await doctorVoiceCallsService.listVoiceCallsForDoctor(req.user.sub, query);
    res.json({ success: true, calls });
  } catch (error) {
    next(error);
  }
}

export async function getOne(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) throw new AppError(401, "Authentication required");
    const callId = String(req.params.callId || "");
    const call = await doctorVoiceCallsService.getVoiceCallForDoctor(req.user.sub, callId);
    res.json({ success: true, call });
  } catch (error) {
    next(error);
  }
}

export async function streamRecording(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) throw new AppError(401, "Authentication required");
    const callId = String(req.params.callId || "");
    const source = await doctorVoiceCallsService.getVoiceCallRecordingSourceForDoctor(
      req.user.sub,
      callId,
    );

    const upstream = await fetch(source.recordingUrl, {
      method: "GET",
      redirect: "follow",
      headers: {
        Accept: "audio/*,application/octet-stream,*/*",
      },
    });

    if (!upstream.ok) {
      throw new AppError(
        upstream.status === 404 ? 404 : 502,
        upstream.status === 404
          ? "Recording file was not found at Synthflow"
          : `Unable to fetch recording from Synthflow (${upstream.status})`,
      );
    }

    const contentType = upstream.headers.get("content-type") || "audio/mpeg";
    const contentLength = upstream.headers.get("content-length");
    const contentDisposition =
      upstream.headers.get("content-disposition") ||
      `inline; filename="voice-call-${source.id}.mp3"`;

    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", contentDisposition);
    res.setHeader("Cache-Control", "private, max-age=300");
    if (contentLength) {
      res.setHeader("Content-Length", contentLength);
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.status(200).send(buffer);
  } catch (error) {
    next(error);
  }
}

export async function syncFromSynthflow(req: Request, res: Response, next: NextFunction) {
  try {
    if (!req.user?.sub) throw new AppError(401, "Authentication required");
    const result = await doctorVoiceCallsService.syncVoiceCallsFromSynthflowForDoctor(req.user.sub);
    res.json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
}

import { Router } from "express";
import * as synthflowController from "../controllers/synthflow.controller.js";

export const synthflowRouter = Router();

/** Synthflow Deployment Settings → Phone → Inbound Webhook URL */
synthflowRouter.post("/inbound", synthflowController.inbound);

/** Synthflow Deployment Settings → Phone → Data Webhook URL (post-call) */
synthflowRouter.get("/data", synthflowController.dataHealth);
synthflowRouter.post("/data", synthflowController.data);
synthflowRouter.get("/inbound", synthflowController.dataHealth);


/** Optional custom actions the agent can invoke mid-call */
synthflowRouter.post("/actions/book", synthflowController.bookAction);
synthflowRouter.post("/actions/availability", synthflowController.availabilityAction);
synthflowRouter.post("/actions/check-appointment", synthflowController.checkAppointmentAction);
synthflowRouter.post("/actions/verify-otp", synthflowController.verifyOtpAction);
synthflowRouter.post("/actions/records-sms", synthflowController.recordsSmsAction);
synthflowRouter.post("/actions/offer-records-upload", synthflowController.offerRecordsUploadAction);
synthflowRouter.post("/actions/report-emergency", synthflowController.reportEmergencyAction);
synthflowRouter.post("/actions/clinic-info", synthflowController.clinicInfoAction);
synthflowRouter.post("/actions/request-manage-otp", synthflowController.requestManageOtpAction);
synthflowRouter.post("/actions/resend-manage-otp", synthflowController.resendManageOtpAction);
synthflowRouter.post("/actions/verify-manage-otp", synthflowController.verifyManageOtpAction);
synthflowRouter.post(
  "/actions/list-manage-appointments",
  synthflowController.listManageAppointmentsAction,
);
synthflowRouter.post("/actions/list-manage-slots", synthflowController.listManageSlotsAction);
synthflowRouter.post("/actions/reschedule-manage", synthflowController.rescheduleManageAction);
synthflowRouter.post("/actions/cancel-manage", synthflowController.cancelManageAction);

/** Helper for operators — returns the complete webhook URLs for this environment */
synthflowRouter.get("/urls", synthflowController.urls);

/** Local npm run dev polls this on production to print the SMS upload link */
synthflowRouter.get("/last-records-upload", synthflowController.lastRecordsUpload);
synthflowRouter.get("/last-invoice-payment", synthflowController.lastInvoicePayment);

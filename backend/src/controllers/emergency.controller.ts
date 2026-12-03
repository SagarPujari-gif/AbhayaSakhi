import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { findUserById } from '../models/user.model';
import {
  acknowledgeEmergencyAlert,
  cancelEmergencyEvent,
  confirmEmergencyEvent,
  createEmergencyEvent,
  getEligibleAndIneligibleContacts,
  getEmergencyAckPreview,
  getEmergencyEventDetails,
  getEmergencyEventsByUser,
  resolveEmergencyEvent,
  updateSmsDeliveryStatusFromWebhook,
} from '../models/emergency.model';
import {
  enqueueEmergencyDispatch,
  retryFailedRecipientNow,
} from '../services/emergencyDispatcher.service';
import { sendEmergencyResolvedEmail } from '../services/email.service';
import { getSmsProviderStatus } from '../services/sms.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createEventSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional().nullable(),
  selectedContactIds: z.array(z.string().uuid('Invalid contact UUID')).max(10).default([]),
  wantsOfficial112: z.boolean().default(false),
  shareLocation: z.boolean().default(false),
  locationLat: z.number().min(-90).max(90).optional().nullable(),
  locationLng: z.number().min(-180).max(180).optional().nullable(),
  locationAccuracyMeters: z.number().min(0).max(100000).optional().nullable(),
  locationLabel: z.string().trim().max(160).optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
  mode: z.enum(['CONFIRMATION_PENDING', 'IMMEDIATE']).default('CONFIRMATION_PENDING'),
});

const resolveEventSchema = z.object({
  notifyRecipients: z.boolean().default(false),
});

const ackSchema = z.object({
  token: z.string().trim().min(32, 'Invalid acknowledgement token').max(256),
});

const sendValidationError = (res: Response, error: z.ZodError): void => {
  res.status(400).json({
    status: 'error',
    error: 'Validation failed',
    details: error.issues.map((i) => ({
      field: i.path.join('.'),
      message: i.message,
    })),
  });
};

// -----------------------------------------------------------------
// GET /api/emergency/eligible-contacts
// -----------------------------------------------------------------

export const getEligibleContacts = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const [{ eligibleContacts, ineligibleContacts }, events] = await Promise.all([
      getEligibleAndIneligibleContacts(userId),
      getEmergencyEventsByUser(userId, 10),
    ]);

    const activeEvent =
      events.find((e) => e.status !== 'RESOLVED' && e.status !== 'CANCELLED') ?? null;

    const smsProviderStatus = getSmsProviderStatus('SOS');

    res.status(200).json({
      status: 'ok',
      eligibleContacts,
      ineligibleContacts,
      activeEvent,
      smsProviderConfigured: smsProviderStatus.configured,
      smsProviderStatus,
      emailChannelConfigured: true,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/emergency/events
// -----------------------------------------------------------------

export const postCreateEmergencyEvent = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = createEventSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const created = await createEmergencyEvent(userId, parsed.data);
    if (!created.success) {
      res.status(400).json({
        status: 'error',
        code: created.code,
        error: created.error,
      });
      return;
    }

    if (
      !created.idempotentReplay &&
      created.event.status === 'NOTIFICATIONS_QUEUED'
    ) {
      enqueueEmergencyDispatch(created.event.id);
    }

    res.status(created.idempotentReplay ? 200 : 201).json({
      status: 'ok',
      idempotentReplay: created.idempotentReplay,
      event: created.event,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/emergency/events/:id/confirm
// -----------------------------------------------------------------

export const postConfirmEmergencyEvent = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const eventId = req.params.id;
    if (!UUID_REGEX.test(eventId)) {
      res.status(400).json({ status: 'error', error: 'Invalid emergency event ID format' });
      return;
    }

    const result = await confirmEmergencyEvent(userId, eventId);
    if (!result.success) {
      res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        error: result.error,
      });
      return;
    }

    if (!result.alreadyDispatched && result.event.status === 'NOTIFICATIONS_QUEUED') {
      enqueueEmergencyDispatch(result.event.id);
    }

    res.status(200).json({
      status: 'ok',
      alreadyDispatched: result.alreadyDispatched,
      event: result.event,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/emergency/events/:id/cancel
// -----------------------------------------------------------------

export const postCancelEmergencyEvent = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const eventId = req.params.id;
    if (!UUID_REGEX.test(eventId)) {
      res.status(400).json({ status: 'error', error: 'Invalid emergency event ID format' });
      return;
    }

    const result = await cancelEmergencyEvent(userId, eventId);
    if (!result.success) {
      res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        code: result.code,
        error: result.error,
      });
      return;
    }

    res.status(200).json({
      status: 'ok',
      message: 'Emergency SOS cancelled during confirmation countdown. No alerts were dispatched.',
      event: result.event,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/emergency/events/:id/resolve
// -----------------------------------------------------------------

export const postResolveEmergencyEvent = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const eventId = req.params.id;
    if (!UUID_REGEX.test(eventId)) {
      res.status(400).json({ status: 'error', error: 'Invalid emergency event ID format' });
      return;
    }

    const parsed = resolveEventSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await resolveEmergencyEvent(userId, eventId);
    if (!result.success) {
      res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        error: result.error,
      });
      return;
    }

    let resolvedUpdateSentCount = 0;
    let resolvedUpdateFailedCount = 0;

    if (parsed.data.notifyRecipients && result.deliveredRecipients.length > 0) {
      const owner = await findUserById(userId);
      const requesterName = owner?.full_name || 'AbhayaSakhi User';
      const resolvedIso = result.event.resolvedAt || new Date().toISOString();

      const outcomes = await Promise.all(
        result.deliveredRecipients.map((r) =>
          sendEmergencyResolvedEmail({
            recipientEmail: r.email,
            recipientName: r.contact_name,
            requesterName,
            resolvedAtIso: resolvedIso,
          })
        )
      );

      for (const out of outcomes) {
        if (out.success) resolvedUpdateSentCount++;
        else resolvedUpdateFailedCount++;
      }
    }

    res.status(200).json({
      status: 'ok',
      message: 'Emergency event marked as resolved.',
      event: result.event,
      resolvedUpdateSentCount,
      resolvedUpdateFailedCount,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// GET /api/emergency/events & :id & :id/recipients
// -----------------------------------------------------------------

export const getEmergencyEvents = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const events = await getEmergencyEventsByUser(userId, 25);
    res.status(200).json({
      status: 'ok',
      events,
    });
  } catch (err) {
    next(err);
  }
};

export const getEmergencyEventById = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const eventId = req.params.id;
    if (!UUID_REGEX.test(eventId)) {
      res.status(400).json({ status: 'error', error: 'Invalid emergency event ID format' });
      return;
    }

    const details = await getEmergencyEventDetails(userId, eventId);
    if (!details) {
      res.status(404).json({ status: 'error', error: 'Emergency event not found' });
      return;
    }

    res.status(200).json({
      status: 'ok',
      event: details.event,
      attempts: details.attempts,
    });
  } catch (err) {
    next(err);
  }
};

export const getEmergencyEventRecipients = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const eventId = req.params.id;
    if (!UUID_REGEX.test(eventId)) {
      res.status(400).json({ status: 'error', error: 'Invalid emergency event ID format' });
      return;
    }

    const details = await getEmergencyEventDetails(userId, eventId);
    if (!details) {
      res.status(404).json({ status: 'error', error: 'Emergency event not found' });
      return;
    }

    res.status(200).json({
      status: 'ok',
      recipients: details.event.recipients ?? [],
      attempts: details.attempts,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/emergency/events/:id/recipients/:recipientId/retry
// -----------------------------------------------------------------

export const postRetryRecipientNotification = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const eventId = req.params.id;
    const recipientId = req.params.recipientId;

    if (!UUID_REGEX.test(eventId) || !UUID_REGEX.test(recipientId)) {
      res.status(400).json({ status: 'error', error: 'Invalid event or recipient ID format' });
      return;
    }

    const requestedChannel =
      req.body?.channel === 'EMAIL' || req.body?.channel === 'SMS'
        ? req.body.channel
        : 'ALL_FAILED';
    const confirmDuplicateRisk = req.body?.confirmDuplicateRisk === true;

    const retryRes = await retryFailedRecipientNow(userId, eventId, recipientId, requestedChannel, {
      confirmDuplicateRisk,
    });
    if (!retryRes.success) {
      res.status(retryRes.code === 'NOT_FOUND' ? 404 : 409).json({
        status: 'error',
        errorCode: retryRes.errorCode,
        error: retryRes.error,
      });
      return;
    }

    const updatedDetails = await getEmergencyEventDetails(userId, eventId);

    res.status(retryRes.accepted ? 200 : 502).json({
      status: retryRes.accepted ? 'ok' : 'error',
      providerAccepted: retryRes.accepted,
      delivered: retryRes.delivered,
      message: retryRes.accepted
        ? 'Retry notification accepted cleanly by provider without duplicating previously accepted channels.'
        : 'Retry attempt did not receive provider acceptance. Check recipient status details.',
      event: updatedDetails?.event ?? null,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Public Token-Protected Recipient Acknowledgement
// -----------------------------------------------------------------

export const getPublicAcknowledgement = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const preview = await getEmergencyAckPreview(token);
    if (!preview.valid) {
      res.status(400).json({ status: 'error', error: preview.error });
      return;
    }

    res.status(200).json({
      status: 'ok',
      acknowledgement: preview.acknowledgement,
    });
  } catch (err) {
    next(err);
  }
};

export const postPublicAcknowledgement = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = ackSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await acknowledgeEmergencyAlert(parsed.data.token);
    if (!result.success) {
      res.status(400).json({ status: 'error', error: result.error });
      return;
    }

    res.status(200).json({
      status: 'ok',
      contactName: result.contactName,
      requesterName: result.requesterName,
      acknowledgedAt: result.acknowledgedAt,
      message: `Thank you, ${result.contactName}. ${result.requesterName} can now see that you acknowledged the alert.`,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/emergency/webhooks/msg91 — Delivery Report Callback
// -----------------------------------------------------------------

export const postMsg91DeliveryWebhook = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const configuredSecret = env.MSG91_WEBHOOK_SECRET?.trim();
    if (!configuredSecret) {
      res.status(503).json({
        status: 'error',
        error: 'MSG91 delivery webhook secret is not configured.',
      });
      return;
    }

    const providedRaw =
      (typeof req.headers['x-msg91-webhook-secret'] === 'string'
        ? req.headers['x-msg91-webhook-secret']
        : typeof req.query.secret === 'string'
          ? req.query.secret
          : ''
      ).trim();

    const bufA = Buffer.from(providedRaw, 'utf8');
    const bufB = Buffer.from(configuredSecret, 'utf8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      res.status(403).json({ status: 'error', error: 'Invalid webhook signature.' });
      return;
    }

    const requestId = String(req.body?.requestId || req.body?.request_id || '').trim();
    const rawStatus = String(req.body?.status || req.body?.deliveryStatus || '').toUpperCase();
    if (!requestId) {
      res.status(400).json({ status: 'error', error: 'Missing requestId.' });
      return;
    }

    let mapped: 'SENT' | 'DELIVERED' | 'FAILED' | 'UNKNOWN' = 'UNKNOWN';
    if (['DELIVERED', 'SUCCESS', '1'].includes(rawStatus)) mapped = 'DELIVERED';
    else if (['SENT', 'SUBMITTED', '2'].includes(rawStatus)) mapped = 'SENT';
    else if (['FAILED', 'REJECTED', 'UNDELIVERED', '3', '16'].includes(rawStatus)) mapped = 'FAILED';

    const outcome = await updateSmsDeliveryStatusFromWebhook({
      providerMessageId: requestId,
      status: mapped,
      errorMessage: typeof req.body?.description === 'string' ? req.body.description : null,
    });

    res.status(200).json({
      status: 'ok',
      updated: outcome.updated,
      smsDeliveryStatus: mapped,
    });
  } catch (err) {
    next(err);
  }
};

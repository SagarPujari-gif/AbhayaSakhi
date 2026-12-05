import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env';
import { extractAuthToken } from '../middlewares/auth.middleware';
import { findUserById } from '../models/user.model';
import {
  acknowledgeEmergencyAlert,
  acknowledgeEmergencyAlertForUser,
  cancelEmergencyEvent,
  confirmEmergencyEvent,
  createEmergencyEvent,
  getEligibleAndIneligibleContacts,
  getEmergencyAckPreview,
  getEmergencyEventDetails,
  getEmergencyEventsByUser,
  getEmergencySchemaCapabilities,
  resolveEmergencyEvent,
  resolveVerifiedContactEmailByToken,
  stopEmergencyEventLocationSharing,
  updateEmergencyEventLocation,
  updateSmsDeliveryStatusFromWebhook,
} from '../models/emergency.model';
import { getOwnerNearbyHelpRequestByEvent } from '../models/nearbyHelpers.model';
import {
  listActiveSubscriptionsForOwner,
  PushSchemaPendingError,
  revokePushSubscription,
  upsertPushSubscription,
} from '../models/pushSubscription.model';
import {
  broadcastSosLocationUpdate,
  deliverPendingSosAlertsForConnectedUser,
  enqueueEmergencyDispatch,
  notifySosClearedForEvent,
  retryFailedRecipientNow,
} from '../services/emergencyDispatcher.service';
import { sendEmergencyResolvedEmail } from '../services/email.service';
import { getPublicSmsProviderStatus } from '../services/sms.service';
import { getWebPushStatus } from '../services/webPush.service';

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

const sosLocationUpdateSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyMeters: z.number().min(0).max(100000).optional().nullable(),
  clientTimestamp: z.string().datetime().optional().nullable(),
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

    const nearbyHelpRequest = activeEvent
      ? await getOwnerNearbyHelpRequestByEvent(userId, activeEvent.id).catch(() => null)
      : null;

    const smsProviderStatus = getPublicSmsProviderStatus('SOS');

    res.status(200).json({
      status: 'ok',
      eligibleContacts,
      ineligibleContacts,
      activeEvent,
      nearbyHelpRequest,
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
  const reqStartMs = Date.now();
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

    const backendLatencyMs = Date.now() - reqStartMs;
    console.info(
      `[SOS] Confirmed & queued event=${result.event.id} alreadyDispatched=${result.alreadyDispatched} backendLatencyMs=${backendLatencyMs}`
    );

    res.status(200).json({
      status: 'ok',
      alreadyDispatched: result.alreadyDispatched,
      backendLatencyMs,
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

    await notifySosClearedForEvent({
      eventId: result.event.id,
      ownerUserId: userId,
      reason: 'CANCELLED',
    });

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

    if (result.alreadyResolved) {
      res.status(200).json({
        status: 'ok',
        alreadyResolved: true,
        message: 'This emergency event has already been marked as resolved.',
        event: result.event,
        resolvedUpdateSentCount: 0,
        resolvedUpdateFailedCount: 0,
      });
      return;
    }

    let resolvedUpdateSentCount = 0;
    let resolvedUpdateFailedCount = 0;
    const owner = await findUserById(userId);
    const requesterName = owner?.full_name || 'AbhayaSakhi User';

    if (parsed.data.notifyRecipients && result.deliveredRecipients.length > 0) {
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

    await notifySosClearedForEvent({
      eventId: result.event.id,
      ownerUserId: userId,
      reason: 'RESOLVED',
      resolvedAt: result.event.resolvedAt,
      requesterName,
      notifyViaPush: parsed.data.notifyRecipients,
    });

    res.status(200).json({
      status: 'ok',
      alreadyResolved: false,
      message:
        parsed.data.notifyRecipients && resolvedUpdateFailedCount > 0 && resolvedUpdateSentCount === 0
          ? 'Emergency event marked resolved, but safe-status email updates could not be sent.'
          : 'Emergency event marked as resolved.',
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

    const nearbyHelpRequest = await getOwnerNearbyHelpRequestByEvent(userId, eventId).catch(() => null);

    res.status(200).json({
      status: 'ok',
      event: details.event,
      attempts: details.attempts,
      nearbyHelpRequest,
    });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// POST /api/emergency/events/:id/location & /location/stop
// -----------------------------------------------------------------

export const postUpdateEmergencyLocation = async (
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

    const parsed = sosLocationUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await updateEmergencyEventLocation(userId, eventId, {
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      accuracyMeters: parsed.data.accuracyMeters ?? null,
      clientTimestamp: parsed.data.clientTimestamp ? new Date(parsed.data.clientTimestamp) : null,
    });

    if (!result.success) {
      const code = result.code === 'NOT_FOUND' ? 404 : result.code === 'SHARING_STOPPED' ? 409 : 400;
      res.status(code).json({ status: 'error', code: result.code, error: result.error });
      return;
    }

    if (!result.deduplicated) {
      const helpReq = await getOwnerNearbyHelpRequestByEvent(userId, eventId).catch(() => null);
      const acceptedHelperUserId =
        helpReq &&
        helpReq.status === 'ACCEPTED' &&
        helpReq.sharePreciseLocationAfterAccept &&
        helpReq.acceptedHelper
          ? helpReq.acceptedHelper.userId
          : null;

      await broadcastSosLocationUpdate({
        eventId: result.event.id,
        ownerUserId: userId,
        sharingState: result.event.locationSharingState,
        lat: result.event.locationLat,
        lng: result.event.locationLng,
        accuracyMeters: result.event.locationAccuracyMeters,
        updatedAt: result.event.locationUpdatedAt || new Date().toISOString(),
        recipients: result.permittedRecipientEmails,
        acceptedHelperUserId,
      });
    }

    res.status(200).json({
      status: 'ok',
      deduplicated: result.deduplicated,
      event: result.event,
    });
  } catch (err) {
    next(err);
  }
};

export const postStopEmergencyLocation = async (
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

    const result = await stopEmergencyEventLocationSharing(userId, eventId);
    if (!result.success) {
      res.status(404).json({ status: 'error', error: result.error });
      return;
    }

    const helpReq = await getOwnerNearbyHelpRequestByEvent(userId, eventId).catch(() => null);
    await broadcastSosLocationUpdate({
      eventId: result.event.id,
      ownerUserId: userId,
      sharingState: 'STOPPED',
      lat: null,
      lng: null,
      accuracyMeters: null,
      updatedAt: result.event.locationRevokedAt || new Date().toISOString(),
      recipients: result.recipientEmails,
      acceptedHelperUserId: helpReq?.acceptedHelper?.userId ?? null,
    });

    res.status(200).json({
      status: 'ok',
      message: 'Live SOS location sharing stopped and coordinates cleared.',
      event: result.event,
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

    await notifySosClearedForEvent({
      eventId: result.eventId,
      ownerUserId: result.ownerUserId,
      reason: 'ACKNOWLEDGED',
      recipientEmail: result.recipientEmail,
      recipientId: result.recipientId,
      acknowledgedAt: result.acknowledgedAt,
    });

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

// -----------------------------------------------------------------
// Web Push Subscription Management & Live Pending SOS Sync
// -----------------------------------------------------------------

const pushSubscriptionSchema = z.object({
  subscription: z.object({
    endpoint: z
      .string()
      .trim()
      .url('Push endpoint must be a valid URL')
      .refine((u) => u.startsWith('https://'), 'Push endpoint must use HTTPS'),
    keys: z.object({
      p256dh: z.string().trim().min(10, 'Invalid p256dh key'),
      auth: z.string().trim().min(8, 'Invalid auth secret'),
    }),
  }),
  deviceLabel: z.string().trim().max(100).optional(),
  invitationToken: z.string().trim().min(32).max(256).optional(),
  ackToken: z.string().trim().min(32).max(256).optional(),
});

const pushUnsubscribeSchema = z.object({
  endpoint: z.string().trim().url('Invalid endpoint URL'),
  invitationToken: z.string().trim().min(32).max(256).optional(),
  ackToken: z.string().trim().min(32).max(256).optional(),
});

const resolveOptionalAuthenticatedUser = async (req: Request) => {
  try {
    const { token } = extractAuthToken(req);
    if (!token) return null;
    const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as {
      sub?: string;
      tv?: number;
    };
    if (typeof decoded?.sub !== 'string') return null;
    const user = await findUserById(decoded.sub);
    if (!user || !user.is_verified) return null;
    if (typeof decoded.tv !== 'number' || decoded.tv !== user.token_version) return null;
    return user;
  } catch {
    return null;
  }
};

export const getWebPushStatusController = async (
  _req: Request,
  res: Response
): Promise<void> => {
  const status = getWebPushStatus();
  const caps = await getEmergencySchemaCapabilities();
  const schemaReady = caps.hasPushSubscriptionsTable;
  const fullyReady =
    status.configured && caps.hasPushSubscriptionsTable && caps.hasRealtimeRecipientColumns;
  res.status(200).json({
    status: 'ok',
    configured: fullyReady,
    publicKey: fullyReady ? status.publicKey : null,
    reason: fullyReady
      ? 'Browser push notifications are active.'
      : 'Browser push alerts are currently unavailable on the server.',
    schemaReady,
    sosRealtimeSchemaReady: caps.hasRealtimeRecipientColumns,
  });
};

export const getMyPushSubscriptionsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const user = await findUserById(userId);
    const [subscriptions, caps] = await Promise.all([
      listActiveSubscriptionsForOwner({
        userId,
        contactEmail: user?.email ?? null,
      }),
      getEmergencySchemaCapabilities(),
    ]);
    const push = getWebPushStatus();
    const schemaReady = caps.hasPushSubscriptionsTable;
    const fullyReady =
      push.configured && caps.hasPushSubscriptionsTable && caps.hasRealtimeRecipientColumns;
    res.status(200).json({
      status: 'ok',
      subscriptions,
      pushStatus: {
        configured: fullyReady,
        publicKey: fullyReady ? push.publicKey : null,
        reason: fullyReady
          ? 'Browser push notifications are active.'
          : 'Browser push alerts are currently unavailable on the server.',
        schemaReady,
        sosRealtimeSchemaReady: caps.hasRealtimeRecipientColumns,
      },
    });
  } catch (err) {
    next(err);
  }
};

export const postSubscribePushController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const [pushStatus, caps] = await Promise.all([
      Promise.resolve(getWebPushStatus()),
      getEmergencySchemaCapabilities(),
    ]);
    if (!pushStatus.configured || !caps.hasPushSubscriptionsTable || !caps.hasRealtimeRecipientColumns) {
      res.status(503).json({
        status: 'error',
        code: 'WEB_PUSH_UNCONFIGURED',
        error: 'Browser push alerts are currently unavailable on the server.',
      });
      return;
    }

    const parsed = pushSubscriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const authUser = await resolveOptionalAuthenticatedUser(req);
    const tokenContact =
      !authUser && (parsed.data.invitationToken || parsed.data.ackToken)
        ? await resolveVerifiedContactEmailByToken({
            invitationToken: parsed.data.invitationToken,
            ackToken: parsed.data.ackToken,
          })
        : null;

    if (!authUser && !tokenContact) {
      res.status(401).json({
        status: 'error',
        error: 'Sign in or open a valid invitation/emergency link to register browser push alerts.',
      });
      return;
    }

    const saved = await upsertPushSubscription({
      userId: authUser?.id ?? null,
      contactEmail: authUser?.email ?? tokenContact?.email ?? null,
      endpoint: parsed.data.subscription.endpoint,
      p256dhKey: parsed.data.subscription.keys.p256dh,
      authSecret: parsed.data.subscription.keys.auth,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      deviceLabel: parsed.data.deviceLabel ?? null,
    });

    res.status(200).json({
      status: 'ok',
      message: 'Browser push alerts enabled for this device.',
      subscription: saved,
    });
  } catch (err) {
    if (err instanceof PushSchemaPendingError) {
      res.status(503).json({
        status: 'error',
        code: err.code,
        error: err.message,
      });
      return;
    }
    next(err);
  }
};

export const postUnsubscribePushController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = pushUnsubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const authUser = await resolveOptionalAuthenticatedUser(req);
    const tokenContact =
      !authUser && (parsed.data.invitationToken || parsed.data.ackToken)
        ? await resolveVerifiedContactEmailByToken({
            invitationToken: parsed.data.invitationToken,
            ackToken: parsed.data.ackToken,
          })
        : null;

    if (!authUser && !tokenContact) {
      res.status(401).json({
        status: 'error',
        error: 'Authentication or valid contact token required to revoke push subscription.',
      });
      return;
    }

    const outcome = await revokePushSubscription({
      endpoint: parsed.data.endpoint,
      userId: authUser?.id ?? null,
      contactEmail: authUser?.email ?? tokenContact?.email ?? null,
    });

    res.status(200).json({
      status: 'ok',
      revoked: outcome.revoked,
      message: 'Browser push alerts disabled on this device.',
    });
  } catch (err) {
    next(err);
  }
};

export const getPendingSosAlertsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const alerts = await deliverPendingSosAlertsForConnectedUser(userId);
    res.status(200).json({
      status: 'ok',
      alerts,
    });
  } catch (err) {
    next(err);
  }
};

export const postAcknowledgeEventForUserController = async (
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

    const user = await findUserById(userId);
    if (!user || !user.is_verified) {
      res.status(401).json({ status: 'error', error: 'Verified session required.' });
      return;
    }

    const recipientId =
      typeof req.body?.recipientId === 'string' && UUID_REGEX.test(req.body.recipientId)
        ? req.body.recipientId
        : undefined;

    const result = await acknowledgeEmergencyAlertForUser({
      userId: user.id,
      userEmail: user.email,
      eventId,
      recipientId,
    });

    if (!result.success) {
      res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        error: result.error,
      });
      return;
    }

    await notifySosClearedForEvent({
      eventId: result.eventId,
      ownerUserId: result.ownerUserId,
      reason: 'ACKNOWLEDGED',
      recipientEmail: result.recipientEmail,
      recipientId: result.recipientId,
      acknowledgedAt: result.acknowledgedAt,
    });

    res.status(200).json({
      status: 'ok',
      eventId: result.eventId,
      recipientId: result.recipientId,
      contactName: result.contactName,
      requesterName: result.requesterName,
      acknowledgedAt: result.acknowledgedAt,
      message: `Thank you, ${result.contactName}. ${result.requesterName} can now see that you acknowledged the alert.`,
    });
  } catch (err) {
    next(err);
  }
};

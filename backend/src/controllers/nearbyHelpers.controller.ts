import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  cancelNearbyHelpRequestByOwner,
  createNearbyHelpRequestForEvent,
  getNearbyHelperProfile,
  getOwnerNearbyHelpRequestByEvent,
  listNearbyHelpOffersForHelper,
  postNearbyHelpMessage,
  respondToNearbyHelpOffer,
  upsertNearbyHelperProfile,
} from '../models/nearbyHelpers.model';
import {
  emitNearbyHelpClearedToHelpers,
  notifyMatchedNearbyHelpers,
} from '../services/emergencyDispatcher.service';
import { emitNearbyHelpStatusToUser } from '../services/socket.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const helperProfileSchema = z.object({
  optedIn: z.boolean(),
  availabilityStatus: z.enum(['OFFLINE', 'AVAILABLE', 'BUSY']).default('OFFLINE'),
  consentAccepted: z.boolean().default(false),
  lat: z.number().min(-90).max(90).optional().nullable(),
  lng: z.number().min(-180).max(180).optional().nullable(),
  accuracyMeters: z.number().min(0).max(100000).optional().nullable(),
  clearLocation: z.boolean().optional().default(false),
});

const createHelpRequestSchema = z.object({
  eventId: z.string().uuid('Valid SOS event UUID is required'),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyMeters: z.number().min(0).max(100000).optional().nullable(),
  shareOwnerName: z.boolean().default(false),
  shareOwnerPhone: z.boolean().default(false),
  sharePreciseLocationAfterAccept: z.boolean().default(true),
  consentAccepted: z.boolean().refine((v) => v === true, {
    message: 'Explicit consent is required to alert verified helpers within 1 km.',
  }),
});

const offerDecisionSchema = z.object({
  note: z.string().trim().max(300).optional(),
});

const messageSchema = z.object({
  message: z.string().trim().min(1, 'Message cannot be empty').max(500),
});

const sendValidationError = (res: Response, error: z.ZodError): void => {
  res.status(400).json({
    status: 'error',
    error: error.issues[0]?.message || 'Validation failed',
    details: error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
  });
};

export const getHelperProfileController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const profile = await getNearbyHelperProfile(userId);
    res.status(200).json({ status: 'ok', profile });
  } catch (err) {
    next(err);
  }
};

export const putHelperProfileController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = helperProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await upsertNearbyHelperProfile(userId, parsed.data);
    if (!result.success) {
      res.status(result.statusCode).json({ status: 'error', error: result.error });
      return;
    }

    res.status(200).json({
      status: 'ok',
      message: result.profile.optedIn
        ? 'Nearby Helper preferences saved.'
        : 'Nearby Helper opt-in disabled and standby coordinates cleared.',
      profile: result.profile,
    });
  } catch (err) {
    next(err);
  }
};

export const postCreateNearbyHelpRequestController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = createHelpRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const created = await createNearbyHelpRequestForEvent(userId, parsed.data);
    if (!created.success) {
      res.status(created.statusCode).json({ status: 'error', error: created.error });
      return;
    }

    if (!created.alreadyExists && created.notifiedHelpers.length > 0) {
      void notifyMatchedNearbyHelpers(created.notifiedHelpers).catch((err) => {
        console.warn('⚠️ [NearbyHelp] Notification dispatch warning:', err?.message || err);
      });
    }

    res.status(created.alreadyExists ? 200 : 201).json({
      status: 'ok',
      alreadyExists: created.alreadyExists,
      request: created.request,
      message:
        created.request.noHelpersMessage ||
        `Sent privacy-redacted assistance alert to ${created.request.helperNotifiedCount} verified helper(s) within 1 km.`,
    });
  } catch (err) {
    next(err);
  }
};

export const getOwnerNearbyHelpByEventController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const eventId = req.params.eventId;
    if (!UUID_REGEX.test(eventId)) {
      res.status(400).json({ status: 'error', error: 'Invalid SOS event ID format' });
      return;
    }

    const request = await getOwnerNearbyHelpRequestByEvent(userId, eventId);
    res.status(200).json({ status: 'ok', request });
  } catch (err) {
    next(err);
  }
};

export const getHelperOffersController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const [profile, offers] = await Promise.all([
      getNearbyHelperProfile(userId),
      listNearbyHelpOffersForHelper(userId),
    ]);
    res.status(200).json({ status: 'ok', profile, offers });
  } catch (err) {
    next(err);
  }
};

export const postAcceptHelperOfferController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const offerId = req.params.offerId;
    if (!UUID_REGEX.test(offerId)) {
      res.status(400).json({ status: 'error', error: 'Invalid offer ID format' });
      return;
    }

    const parsed = offerDecisionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const outcome = await respondToNearbyHelpOffer(userId, offerId, 'ACCEPT', parsed.data.note);
    if (!outcome.success) {
      res.status(outcome.statusCode).json({ status: 'error', error: outcome.error });
      return;
    }

    emitNearbyHelpStatusToUser(outcome.ownerUserId, 'nearby-help:accepted', {
      requestId: outcome.requestId,
      eventId: outcome.eventId,
      helperFirstName: outcome.helperFirstName,
      acceptedAt: new Date().toISOString(),
    });

    res.status(200).json({
      status: 'ok',
      message: 'Accepted nearby assistance request. Follow coordination details carefully.',
      requestId: outcome.requestId,
    });
  } catch (err) {
    next(err);
  }
};

export const postDeclineHelperOfferController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const offerId = req.params.offerId;
    if (!UUID_REGEX.test(offerId)) {
      res.status(400).json({ status: 'error', error: 'Invalid offer ID format' });
      return;
    }

    const parsed = offerDecisionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const outcome = await respondToNearbyHelpOffer(userId, offerId, 'DECLINE', parsed.data.note);
    if (!outcome.success) {
      res.status(outcome.statusCode).json({ status: 'error', error: outcome.error });
      return;
    }

    emitNearbyHelpStatusToUser(outcome.ownerUserId, 'nearby-help:declined', {
      requestId: outcome.requestId,
      eventId: outcome.eventId,
      declinedAt: new Date().toISOString(),
    });

    res.status(200).json({
      status: 'ok',
      message: 'Declined nearby assistance request.',
    });
  } catch (err) {
    next(err);
  }
};

export const postNearbyHelpMessageController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const requestId = req.params.requestId;
    if (!UUID_REGEX.test(requestId)) {
      res.status(400).json({ status: 'error', error: 'Invalid request ID format' });
      return;
    }

    const parsed = messageSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await postNearbyHelpMessage(userId, requestId, parsed.data.message);
    if (!result.success) {
      res.status(result.statusCode).json({ status: 'error', error: result.error });
      return;
    }

    emitNearbyHelpStatusToUser(result.recipientUserId, 'nearby-help:message', {
      requestId,
      eventId: result.eventId,
      message: result.message,
    });

    res.status(201).json({
      status: 'ok',
      messageItem: result.message,
    });
  } catch (err) {
    next(err);
  }
};

export const postCancelNearbyHelpRequestController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const requestId = req.params.requestId;
    if (!UUID_REGEX.test(requestId)) {
      res.status(400).json({ status: 'error', error: 'Invalid request ID format' });
      return;
    }

    const result = await cancelNearbyHelpRequestByOwner(userId, requestId);
    if (!result.success) {
      res.status(result.statusCode).json({ status: 'error', error: result.error });
      return;
    }

    emitNearbyHelpClearedToHelpers(result.helperUserIdsToNotify, requestId, 'CANCELLED');

    res.status(200).json({
      status: 'ok',
      message: 'Nearby verified helper request cancelled and helper access revoked.',
    });
  } catch (err) {
    next(err);
  }
};

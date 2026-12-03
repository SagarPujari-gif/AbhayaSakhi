import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { findUserById } from '../models/user.model';
import {
  addEligibleRecipientToJourney,
  createLiveJourney,
  extendJourneyEta,
  finishLiveJourney,
  getActiveJourneyRecipients,
  getJourneyDetailsForOwner,
  getJourneyEligibleContacts,
  getRecipientLiveJourneyView,
  listUserLiveJourneys,
  recordLiveCheckIn,
  revokeJourneyRecipientAccess,
  saveJourneyLocationPoint,
  startDraftJourney,
  updateJourneySharingControl,
} from '../models/journey.model';
import {
  dispatchJourneyEmailsToRecipients,
  runMissedEtaEvaluationSweep,
} from '../services/journeyMonitor.service';
import {
  emitJourneyLocationUpdate,
  emitJourneyStatusUpdate,
  revokeRecipientSockets,
} from '../services/socket.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createJourneySchema = z.object({
  title: z.string().trim().max(160).optional().nullable(),
  originLabel: z.string().trim().max(160).optional().nullable(),
  destinationLabel: z
    .string({ required_error: 'Destination is required' })
    .trim()
    .min(2, 'Destination must be at least 2 characters')
    .max(160, 'Destination cannot exceed 160 characters'),
  notes: z.string().trim().max(500).optional().nullable(),
  expectedDepartureAt: z.string().datetime().optional(),
  estimatedArrivalAt: z.string().datetime({ message: 'Provide a valid ISO arrival timestamp' }),
  intervalMinutes: z.coerce.number().int().min(5).max(180).default(15),
  gracePeriodMinutes: z.coerce.number().int().min(1).max(60).default(10),
  autoEscalateOnMissedEta: z.boolean().default(false),
  shareLocation: z.boolean().default(false),
  shareDestinationWithRecipients: z.boolean().default(true),
  selectedContactIds: z.array(z.string().uuid('Invalid contact UUID')).max(10).default([]),
  mode: z.enum(['DRAFT', 'ACTIVE']).default('ACTIVE'),
  originLat: z.number().min(-90).max(90).optional().nullable(),
  originLng: z.number().min(-180).max(180).optional().nullable(),
  destinationLat: z.number().min(-90).max(90).optional().nullable(),
  destinationLng: z.number().min(-180).max(180).optional().nullable(),
});

const locationUpdateSchema = z.object({
  lat: z.number().min(-90, 'Latitude out of range').max(90, 'Latitude out of range'),
  lng: z.number().min(-180, 'Longitude out of range').max(180, 'Longitude out of range'),
  heading: z.number().min(0).max(360).optional().nullable(),
  accuracyMeters: z.number().min(0).max(100000).optional().nullable(),
  clientTimestamp: z.string().datetime().optional().nullable(),
});

const checkInSchema = z.object({
  note: z.string().trim().max(300).optional(),
  notifyRecipients: z.boolean().optional().default(false),
});

const extendEtaSchema = z.object({
  estimatedArrivalAt: z.string().datetime({ message: 'Provide a valid ISO timestamp for ETA' }),
  note: z.string().trim().max(300).optional(),
  notifyRecipients: z.boolean().optional().default(true),
});

const addRecipientSchema = z.object({
  trustedContactId: z.string().uuid('Valid contact UUID is required'),
});

const finishJourneySchema = z.object({
  confirmArrival: z.boolean().optional().default(true),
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
// Public Token-Authenticated Recipient Live View
// -----------------------------------------------------------------

export const getPublicRecipientJourneyView = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const result = await getRecipientLiveJourneyView(token);
    if (!result.authorized) {
      res.status(result.status).json({ status: 'error', error: result.error });
      return;
    }
    res.status(200).json({ status: 'ok', view: result.view });
  } catch (err) {
    next(err);
  }
};

// -----------------------------------------------------------------
// Owner Journey Endpoints
// -----------------------------------------------------------------

export const getEligibleJourneyContactsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const data = await getJourneyEligibleContacts(userId);
    res.status(200).json({ status: 'ok', ...data });
  } catch (err) {
    next(err);
  }
};

export const getJourneysController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const data = await listUserLiveJourneys(userId);
    res.status(200).json({ status: 'ok', ...data });
  } catch (err) {
    next(err);
  }
};

export const postCreateJourneyController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = createJourneySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const departure = parsed.data.expectedDepartureAt
      ? new Date(parsed.data.expectedDepartureAt)
      : new Date();
    const eta = new Date(parsed.data.estimatedArrivalAt);

    const created = await createLiveJourney(userId, {
      ...parsed.data,
      expectedDepartureAt: departure,
      estimatedArrivalAt: eta,
    });

    if (!created.success) {
      const code =
        created.code === 'ACTIVE_EXISTS' ? 409 : 400;
      res.status(code).json({ status: 'error', error: created.error });
      return;
    }

    let notificationOutcome = { accepted: 0, delivered: 0, failed: 0, unknown: 0 };
    if (created.journey.status === 'ACTIVE' && created.recipients.length > 0) {
      const owner = await findUserById(userId);
      notificationOutcome = await dispatchJourneyEmailsToRecipients({
        ownerName: owner?.full_name || 'AbhayaSakhi User',
        journey: created.journey,
        recipients: created.recipients,
        eventType: 'STARTED',
        rawTokensByRecipientId: created.rawTokensByRecipientId,
      });
    }

    res.status(201).json({
      status: 'ok',
      message:
        created.journey.status === 'ACTIVE'
          ? 'Journey started successfully.'
          : 'Journey draft saved.',
      journey: created.journey,
      recipients: created.recipients,
      notificationOutcome,
    });
  } catch (err) {
    next(err);
  }
};

export const postStartDraftJourneyController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID' });
      return;
    }

    const started = await startDraftJourney(userId, journeyId);
    if (!started.success) {
      res.status(started.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        error: started.error,
      });
      return;
    }

    let notificationOutcome = { accepted: 0, delivered: 0, failed: 0, unknown: 0 };
    if (started.recipients.length > 0) {
      const owner = await findUserById(userId);
      notificationOutcome = await dispatchJourneyEmailsToRecipients({
        ownerName: owner?.full_name || 'AbhayaSakhi User',
        journey: started.journey,
        recipients: started.recipients,
        eventType: 'STARTED',
        rawTokensByRecipientId: started.rawTokensByRecipientId,
      });
    }

    res.status(200).json({
      status: 'ok',
      journey: started.journey,
      recipients: started.recipients,
      notificationOutcome,
    });
  } catch (err) {
    next(err);
  }
};

export const getJourneyDetailsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID' });
      return;
    }

    const details = await getJourneyDetailsForOwner(userId, journeyId);
    if (!details) {
      res.status(404).json({ status: 'error', error: 'Journey not found' });
      return;
    }

    res.status(200).json({ status: 'ok', ...details });
  } catch (err) {
    next(err);
  }
};

export const postLocationUpdateController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID' });
      return;
    }

    const parsed = locationUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const saved = await saveJourneyLocationPoint(userId, journeyId, {
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      heading: parsed.data.heading ?? null,
      accuracyMeters: parsed.data.accuracyMeters ?? null,
      clientTimestamp: parsed.data.clientTimestamp
        ? new Date(parsed.data.clientTimestamp)
        : null,
    });

    if (!saved.success) {
      res.status(saved.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        error: saved.error,
      });
      return;
    }

    if (!saved.deduplicated && saved.point) {
      await emitJourneyLocationUpdate(journeyId, {
        lat: saved.point.lat,
        lng: saved.point.lng,
        heading: saved.journey.lastHeading ?? null,
        accuracyMeters: saved.point.accuracyMeters,
        updatedAt: saved.point.recordedAt,
      });
    }

    res.status(200).json({
      status: 'ok',
      deduplicated: saved.deduplicated,
      journey: saved.journey,
      point: saved.point ?? null,
    });
  } catch (err) {
    next(err);
  }
};

const handleSharingAction = async (
  req: Request,
  res: Response,
  next: NextFunction,
  action: 'PAUSE' | 'RESUME' | 'STOP'
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID' });
      return;
    }

    const result = await updateJourneySharingControl(userId, journeyId, action);
    if (!result.success) {
      res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        error: result.error,
      });
      return;
    }

    await emitJourneyStatusUpdate(journeyId, {
      status: result.journey.status,
      sharingState: result.journey.sharingState,
      estimatedArrivalAt: result.journey.estimatedArrivalAt,
      lastCheckInAt: result.journey.lastCheckInAt,
      eventType: action === 'STOP' ? 'SHARING_STOPPED' : action,
    });

    if (action === 'STOP') {
      const [owner, recipients] = await Promise.all([
        findUserById(userId),
        getActiveJourneyRecipients(journeyId),
      ]);
      if (recipients.length > 0) {
        await dispatchJourneyEmailsToRecipients({
          ownerName: owner?.full_name || 'AbhayaSakhi User',
          journey: result.journey,
          recipients,
          eventType: 'SHARING_STOPPED',
        });
      }
    }

    res.status(200).json({ status: 'ok', journey: result.journey });
  } catch (err) {
    next(err);
  }
};

export const postPauseSharingController = (req: Request, res: Response, next: NextFunction) =>
  handleSharingAction(req, res, next, 'PAUSE');

export const postResumeSharingController = (req: Request, res: Response, next: NextFunction) =>
  handleSharingAction(req, res, next, 'RESUME');

export const postStopSharingController = (req: Request, res: Response, next: NextFunction) =>
  handleSharingAction(req, res, next, 'STOP');

export const postCheckInController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID' });
      return;
    }

    const parsed = checkInSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await recordLiveCheckIn(userId, journeyId, parsed.data.note);
    if (!result.success) {
      res.status(404).json({ status: 'error', error: result.error });
      return;
    }

    await emitJourneyStatusUpdate(journeyId, {
      status: result.journey.status,
      sharingState: result.journey.sharingState,
      estimatedArrivalAt: result.journey.estimatedArrivalAt,
      lastCheckInAt: result.journey.lastCheckInAt,
      eventType: 'CHECK_IN',
    });

    if (parsed.data.notifyRecipients) {
      const [owner, recipients] = await Promise.all([
        findUserById(userId),
        getActiveJourneyRecipients(journeyId),
      ]);
      if (recipients.length > 0) {
        await dispatchJourneyEmailsToRecipients({
          ownerName: owner?.full_name || 'AbhayaSakhi User',
          journey: result.journey,
          recipients,
          eventType: 'CHECK_IN',
          note: parsed.data.note,
        });
      }
    }

    res.status(200).json({
      status: 'ok',
      message: 'Safety check-in recorded.',
      journey: result.journey,
    });
  } catch (err) {
    next(err);
  }
};

export const postExtendEtaController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID' });
      return;
    }

    const parsed = extendEtaSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await extendJourneyEta(
      userId,
      journeyId,
      new Date(parsed.data.estimatedArrivalAt),
      parsed.data.note
    );
    if (!result.success) {
      res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        error: result.error,
      });
      return;
    }

    await emitJourneyStatusUpdate(journeyId, {
      status: result.journey.status,
      sharingState: result.journey.sharingState,
      estimatedArrivalAt: result.journey.estimatedArrivalAt,
      lastCheckInAt: result.journey.lastCheckInAt,
      eventType: 'ETA_EXTENDED',
    });

    if (parsed.data.notifyRecipients) {
      const [owner, recipients] = await Promise.all([
        findUserById(userId),
        getActiveJourneyRecipients(journeyId),
      ]);
      if (recipients.length > 0) {
        await dispatchJourneyEmailsToRecipients({
          ownerName: owner?.full_name || 'AbhayaSakhi User',
          journey: result.journey,
          recipients,
          eventType: 'ETA_EXTENDED',
          note: parsed.data.note,
        });
      }
    }

    res.status(200).json({
      status: 'ok',
      message: 'Estimated arrival time updated.',
      journey: result.journey,
    });
  } catch (err) {
    next(err);
  }
};

const handleFinishJourney = async (
  req: Request,
  res: Response,
  next: NextFunction,
  outcome: 'COMPLETED' | 'CANCELLED'
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID' });
      return;
    }

    const parsed = finishJourneySchema.safeParse(req.body ?? {});
    const confirmArrival = parsed.success ? parsed.data.confirmArrival : outcome === 'COMPLETED';

    const result = await finishLiveJourney(userId, journeyId, outcome, confirmArrival);
    if (!result.success) {
      res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        error: result.error,
      });
      return;
    }

    await emitJourneyStatusUpdate(journeyId, {
      status: result.journey.status,
      sharingState: result.journey.sharingState,
      estimatedArrivalAt: result.journey.estimatedArrivalAt,
      lastCheckInAt: result.journey.lastCheckInAt,
      eventType: outcome,
    });

    if (!result.alreadyFinished) {
      const [owner, recipients] = await Promise.all([
        findUserById(userId),
        getActiveJourneyRecipients(journeyId),
      ]);
      if (recipients.length > 0) {
        await dispatchJourneyEmailsToRecipients({
          ownerName: owner?.full_name || 'AbhayaSakhi User',
          journey: result.journey,
          recipients,
          eventType: outcome,
        });
      }
    }

    res.status(200).json({
      status: 'ok',
      message: outcome === 'COMPLETED' ? 'Journey completed safely.' : 'Journey cancelled.',
      journey: result.journey,
    });
  } catch (err) {
    next(err);
  }
};

export const postCompleteJourneyController = (req: Request, res: Response, next: NextFunction) =>
  handleFinishJourney(req, res, next, 'COMPLETED');

export const postCancelJourneyController = (req: Request, res: Response, next: NextFunction) =>
  handleFinishJourney(req, res, next, 'CANCELLED');

export const postAddRecipientController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID' });
      return;
    }

    const parsed = addRecipientSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const added = await addEligibleRecipientToJourney(
      userId,
      journeyId,
      parsed.data.trustedContactId
    );
    if (!added.success) {
      res.status(added.code === 'NOT_FOUND' ? 404 : 400).json({
        status: 'error',
        error: added.error,
      });
      return;
    }

    const owner = await findUserById(userId);
    await dispatchJourneyEmailsToRecipients({
      ownerName: owner?.full_name || 'AbhayaSakhi User',
      journey: added.journey,
      recipients: [added.recipient],
      eventType: 'LOCATION_GRANTED',
      rawTokensByRecipientId: { [added.recipient.id]: added.rawToken },
    });

    res.status(201).json({
      status: 'ok',
      recipient: added.recipient,
    });
  } catch (err) {
    next(err);
  }
};

export const deleteRecipientController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    const recipientId = req.params.recipientId;
    if (!UUID_REGEX.test(journeyId) || !UUID_REGEX.test(recipientId)) {
      res.status(400).json({ status: 'error', error: 'Invalid ID format' });
      return;
    }

    const revoked = await revokeJourneyRecipientAccess(userId, journeyId, recipientId);
    if (!revoked) {
      res.status(404).json({ status: 'error', error: 'Journey recipient not found' });
      return;
    }

    revokeRecipientSockets(journeyId, recipientId);

    res.status(200).json({
      status: 'ok',
      message: `Access immediately revoked for ${revoked.contactName}.`,
      recipient: revoked,
    });
  } catch (err) {
    next(err);
  }
};

export const postEvaluateJourneyController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const journeyId = req.params.id;
    if (!UUID_REGEX.test(journeyId)) {
      res.status(400).json({ status: 'error', error: 'Invalid journey ID' });
      return;
    }

    const details = await getJourneyDetailsForOwner(userId, journeyId);
    if (!details) {
      res.status(404).json({ status: 'error', error: 'Journey not found' });
      return;
    }

    const evaluation = await runMissedEtaEvaluationSweep(journeyId);
    const updated = await getJourneyDetailsForOwner(userId, journeyId);

    res.status(200).json({
      status: 'ok',
      evaluation,
      journey: updated?.journey ?? details.journey,
    });
  } catch (err) {
    next(err);
  }
};

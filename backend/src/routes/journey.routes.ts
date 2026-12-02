import { Router, Request } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import { requireAuth } from '../middlewares/auth.middleware';
import {
  deleteRecipientController,
  getEligibleJourneyContactsController,
  getJourneyDetailsController,
  getJourneysController,
  getPublicRecipientJourneyView,
  postAddRecipientController,
  postCancelJourneyController,
  postCheckInController,
  postCompleteJourneyController,
  postCreateJourneyController,
  postEvaluateJourneyController,
  postExtendEtaController,
  postLocationUpdateController,
  postPauseSharingController,
  postResumeSharingController,
  postStartDraftJourneyController,
  postStopSharingController,
} from '../controllers/journey.controller';

const router = Router();

const userKey = (req: Request): string =>
  String((req as any).userId || req.ip || 'unknown');

const locationRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30, // allows smooth ~5-10s GPS updates without false blocks while preventing floods
  keyGenerator: userKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many location updates submitted in one minute.',
  },
});

const liveViewLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many journey view requests. Please wait briefly.',
  },
});

// Public token-authenticated recipient live view
router.get('/live-view', liveViewLimiter, getPublicRecipientJourneyView);

// All remaining Journey Guardian endpoints require owner authentication
router.use(requireAuth);

router.get('/eligible-contacts', getEligibleJourneyContactsController);
router.get('/', getJourneysController);
router.post('/', postCreateJourneyController);
router.get('/:id', getJourneyDetailsController);
router.post('/:id/start', postStartDraftJourneyController);
router.post('/:id/location', locationRateLimiter, postLocationUpdateController);
router.post('/:id/sharing/pause', postPauseSharingController);
router.post('/:id/sharing/resume', postResumeSharingController);
router.post('/:id/sharing/stop', postStopSharingController);
router.post('/:id/check-in', postCheckInController);
router.post('/:id/eta', postExtendEtaController);
router.post('/:id/complete', postCompleteJourneyController);
router.post('/:id/cancel', postCancelJourneyController);
router.post('/:id/recipients', postAddRecipientController);
router.delete('/:id/recipients/:recipientId', deleteRecipientController);
router.post('/:id/evaluate', postEvaluateJourneyController);

export default router;

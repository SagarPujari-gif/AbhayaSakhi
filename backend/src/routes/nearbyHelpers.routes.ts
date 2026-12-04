import { Router, Request } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import { requireAuth } from '../middlewares/auth.middleware';
import {
  getHelperOffersController,
  getHelperProfileController,
  getOwnerNearbyHelpByEventController,
  postAcceptHelperOfferController,
  postCancelNearbyHelpRequestController,
  postCreateNearbyHelpRequestController,
  postDeclineHelperOfferController,
  postNearbyHelpMessageController,
  putHelperProfileController,
} from '../controllers/nearbyHelpers.controller';

const router = Router();

const userKey = (req: Request): string =>
  String((req as any).userId || req.ip || 'unknown');

const helpRequestLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 10,
  keyGenerator: userKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many nearby helper assistance requests in a short window.',
  },
});

const helpActionLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  keyGenerator: userKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many nearby helper actions. Please wait a moment.',
  },
});

// Strictly authenticated: never expose nearby help requests on public or unauthenticated routes
router.use(requireAuth);

router.get('/helper/profile', getHelperProfileController);
router.put('/helper/profile', helpActionLimiter, putHelperProfileController);
router.get('/offers', getHelperOffersController);
router.post('/offers/:offerId/accept', helpActionLimiter, postAcceptHelperOfferController);
router.post('/offers/:offerId/decline', helpActionLimiter, postDeclineHelperOfferController);

router.post('/requests', helpRequestLimiter, postCreateNearbyHelpRequestController);
router.get('/requests/by-event/:eventId', getOwnerNearbyHelpByEventController);
router.post('/requests/:requestId/cancel', helpActionLimiter, postCancelNearbyHelpRequestController);
router.post('/requests/:requestId/messages', helpActionLimiter, postNearbyHelpMessageController);

export default router;

import { Router, Request } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import { requireAuth } from '../middlewares/auth.middleware';
import {
  getEligibleContacts,
  postCreateEmergencyEvent,
  postConfirmEmergencyEvent,
  postCancelEmergencyEvent,
  postResolveEmergencyEvent,
  postUpdateEmergencyLocation,
  postStopEmergencyLocation,
  getEmergencyEvents,
  getEmergencyEventById,
  getEmergencyEventRecipients,
  postRetryRecipientNotification,
  getPublicAcknowledgement,
  postPublicAcknowledgement,
  postMsg91DeliveryWebhook,
  getWebPushStatusController,
  getMyPushSubscriptionsController,
  postSubscribePushController,
  postUnsubscribePushController,
  getPendingSosAlertsController,
  postAcknowledgeEventForUserController,
} from '../controllers/emergency.controller';

const router = Router();

const userKey = (req: Request): string =>
  String((req as any).userId || req.ip || 'unknown');

const sosCreateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 20,
  keyGenerator: userKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many emergency SOS requests in a short window. Dial 112 directly if in immediate danger.',
  },
});

const retryLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 25,
  keyGenerator: userKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many notification retries. Please wait briefly before retrying.',
  },
});

const ackLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many acknowledgement requests. Please try again shortly.',
  },
});

// Public token-authenticated acknowledgement endpoints (no login required for recipient)
router.get('/acknowledgements', ackLimiter, getPublicAcknowledgement);
router.post('/acknowledgements', ackLimiter, postPublicAcknowledgement);

// Secret-authenticated MSG91 Delivery Report webhook callback
router.post('/webhooks/msg91', postMsg91DeliveryWebhook);

// Standards-based Web Push VAPID public key & token-or-session subscription management
router.get('/push/status', getWebPushStatusController);
router.post('/push/subscribe', postSubscribePushController);
router.post('/push/unsubscribe', postUnsubscribePushController);

// All remaining Emergency SOS endpoints strictly require authentication
router.use(requireAuth);

router.get('/push/subscriptions', getMyPushSubscriptionsController);
router.get('/pending-alerts', getPendingSosAlertsController);
router.post('/events/:id/acknowledge', postAcknowledgeEventForUserController);

router.get('/eligible-contacts', getEligibleContacts);
router.post('/events', sosCreateLimiter, postCreateEmergencyEvent);
router.get('/events', getEmergencyEvents);
router.get('/events/:id', getEmergencyEventById);
router.post('/events/:id/confirm', sosCreateLimiter, postConfirmEmergencyEvent);
router.post('/events/:id/cancel', postCancelEmergencyEvent);
router.post('/events/:id/resolve', postResolveEmergencyEvent);
router.post('/events/:id/location', postUpdateEmergencyLocation);
router.post('/events/:id/location/stop', postStopEmergencyLocation);
router.get('/events/:id/recipients', getEmergencyEventRecipients);
router.post('/events/:id/recipients/:recipientId/retry', retryLimiter, postRetryRecipientNotification);

export default router;

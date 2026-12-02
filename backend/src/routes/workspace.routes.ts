import { Router, Request } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import { requireAuth } from '../middlewares/auth.middleware';
import {
  getWorkspaceOverview,
  getPrivacySettings,
  patchPrivacySettings,
  postStopAllLocationSharing,
  getTrustedContacts,
  postTrustedContact,
  patchTrustedContact,
  removeTrustedContact,
  postSendContactOtp,
  postVerifyContactOtp,
  postSendContactPhoneOtp,
  postVerifyContactPhoneOtp,
  patchContactSmsConsent,
  postSendContactInvitation,
  getJourneys,
  postStartJourney,
  postCheckInJourney,
  postEndJourney,
  postEmergencyEvent,
} from '../controllers/workspace.controller';

const router = Router();

const userAndContactKey = (req: Request): string => {
  const userId = (req as any).userId || req.ip || 'unknown';
  const contactId = req.params.id || '';
  return `${userId}:${contactId}`;
};

const contactSendOtpLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 10,
  keyGenerator: userAndContactKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many contact verification code requests. Please try again later.',
  },
});

const contactVerifyOtpLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 30,
  keyGenerator: userAndContactKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many verification code attempts for this contact. Please try again later.',
  },
});

const contactInviteLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 10,
  keyGenerator: userAndContactKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many invitation requests for this contact. Please try again later.',
  },
});

// Every workspace endpoint requires an authenticated, verified session
router.use(requireAuth);

router.get('/overview', getWorkspaceOverview);

router.get('/privacy', getPrivacySettings);
router.patch('/privacy', patchPrivacySettings);
router.post('/privacy/stop-all-sharing', postStopAllLocationSharing);

router.get('/contacts', getTrustedContacts);
router.post('/contacts', postTrustedContact);
router.patch('/contacts/:id', patchTrustedContact);
router.delete('/contacts/:id', removeTrustedContact);
router.post('/contacts/:id/send-otp', contactSendOtpLimiter, postSendContactOtp);
router.post('/contacts/:id/verify-otp', contactVerifyOtpLimiter, postVerifyContactOtp);
router.post('/contacts/:id/phone/send-otp', contactSendOtpLimiter, postSendContactPhoneOtp);
router.post('/contacts/:id/phone/verify-otp', contactVerifyOtpLimiter, postVerifyContactPhoneOtp);
router.patch('/contacts/:id/sms-consent', patchContactSmsConsent);
router.post('/contacts/:id/invite', contactInviteLimiter, postSendContactInvitation);

router.get('/journeys', getJourneys);
router.post('/journeys', postStartJourney);
router.post('/journeys/:id/check-in', postCheckInJourney);
router.post('/journeys/:id/end', postEndJourney);

router.post('/emergency-events', postEmergencyEvent);

export default router;

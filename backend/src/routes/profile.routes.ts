import { Router, Request } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import { requireAuth } from '../middlewares/auth.middleware';
import {
  uploadAvatar,
  handleUploadError,
  validateImageContent,
} from '../middlewares/upload.middleware';
import {
  getProfile,
  getUserAvatar,
  updateProfile,
  uploadPhoto,
  deletePhoto,
  postSendProfilePhoneOtp,
  postVerifyProfilePhoneOtp,
  patchProfilePhoneConsent,
  deleteProfilePhone,
} from '../controllers/profile.controller';

const router = Router();

const userRateKey = (req: Request): string => String((req as any).userId || req.ip || 'unknown');
const phoneOtpLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 10,
  keyGenerator: userRateKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'error', error: 'Too many mobile OTP attempts. Please try again later.' },
});

const verifyPhoneOtpLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 30,
  keyGenerator: userRateKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'error', error: 'Too many mobile OTP verification attempts. Please try again later.' },
});

// All profile endpoints require a valid JWT session
router.use(requireAuth);

// GET /api/profile/me
router.get('/me', getProfile);

// PATCH /api/profile/me
router.patch('/me', updateProfile);

// Mobile OTP verification & removal
router.post('/me/phone/send-otp', phoneOtpLimiter, postSendProfilePhoneOtp);
router.post('/me/phone/verify-otp', verifyPhoneOtpLimiter, postVerifyProfilePhoneOtp);
router.patch('/me/phone/consent', patchProfilePhoneConsent);
router.delete('/me/phone', deleteProfilePhone);

// GET /api/profile/avatars/:userId
router.get('/avatars/:userId', getUserAvatar);

// POST /api/profile/me/photo
router.post(
  '/me/photo',
  uploadAvatar.single('photo'),
  handleUploadError,
  validateImageContent,
  uploadPhoto
);

// DELETE /api/profile/me/photo
router.delete('/me/photo', deletePhoto);

export default router;

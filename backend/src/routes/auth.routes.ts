import { Router, Request } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import {
  register,
  login,
  verifyOtp,
  resendOtp,
  getMe,
  getCsrfToken,
  logout,
  postRecordActivity,
  forgotPassword,
  resetPassword,
} from '../controllers/auth.controller';
import { requireAuth } from '../middlewares/auth.middleware';

const router = Router();

/**
 * Key rate limiters by client IP + normalized email address so activity on one
 * Gmail account does not lock out separate accounts sharing localhost or a NAT IP.
 */
const ipAndEmailKey = (req: Request): string => {
  const ip = req.ip || 'unknown';
  const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';
  return email ? `${ip}:${email}` : ip;
};

const registerRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 15,
  keyGenerator: ipAndEmailKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many registration attempts. Please try again later.',
  },
  skipSuccessfulRequests: false,
});

const forgotPasswordRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 8,
  keyGenerator: ipAndEmailKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many password recovery requests. Please try again later.',
  },
  skipSuccessfulRequests: false,
});

const resetPasswordRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 10,
  keyGenerator: (req: Request) => req.ip || 'unknown',
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many password reset attempts. Please try again later.',
  },
  skipSuccessfulRequests: false,
});

const loginRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.RATE_LIMIT_MAX_REQUESTS,
  keyGenerator: ipAndEmailKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many login attempts for this account. Please try again later.',
  },
  skipSuccessfulRequests: true,
});

const verifyOtpRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 15,
  keyGenerator: ipAndEmailKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many verification attempts for this account. Please try again later.',
  },
  skipSuccessfulRequests: false,
});

const resendOtpRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 10,
  keyGenerator: ipAndEmailKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many OTP resend requests for this email. Please try again later.',
  },
  skipSuccessfulRequests: false,
});

// GET /api/auth/csrf — initialize double-submit CSRF cookie
router.get('/csrf', getCsrfToken);

// POST /api/auth/register
router.post('/register', registerRateLimiter, register);

// POST /api/auth/login
router.post('/login', loginRateLimiter, login);

// POST /api/auth/logout
router.post('/logout', logout);
router.post('/activity', requireAuth, postRecordActivity);

// POST /api/auth/verify-otp
router.post('/verify-otp', verifyOtpRateLimiter, verifyOtp);

// POST /api/auth/resend-otp
router.post('/resend-otp', resendOtpRateLimiter, resendOtp);

// POST /api/auth/forgot-password
router.post('/forgot-password', forgotPasswordRateLimiter, forgotPassword);

// POST /api/auth/reset-password
router.post('/reset-password', resetPasswordRateLimiter, resetPassword);

// GET /api/auth/me — requires a valid session
router.get('/me', requireAuth, getMe);

export default router;

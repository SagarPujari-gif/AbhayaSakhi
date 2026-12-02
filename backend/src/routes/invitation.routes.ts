import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import {
  getPublicContactInvitation,
  postRespondContactInvitation,
} from '../controllers/workspace.controller';

const router = Router();

const invitationRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    error: 'Too many invitation requests. Please try again later.',
  },
});

router.get('/', invitationRateLimiter, getPublicContactInvitation);
router.post('/respond', invitationRateLimiter, postRespondContactInvitation);

export default router;

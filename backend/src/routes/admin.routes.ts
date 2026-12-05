import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '../middlewares/auth.middleware';
import { requireRole } from '../middlewares/role.middleware';
import {
  getAdminChannelsStatus,
  getAdminHelperQueue,
  getAdminUsers,
  getAdminUserLoginHistory,
  getAdminActivitySummaryController,
  getAdminUserActivityHistoryController,
  updateHelperVerificationByAdmin,
  updateUserRoleByAdmin,
} from '../controllers/admin.controller';

const router = Router();

const adminModerationLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'error', error: 'Too many moderation actions. Please wait a moment.' },
});

router.use(requireAuth);

// Admin & Moderator verification queue for Nearby Verified Helpers
router.get('/helpers/queue', requireRole(['ADMIN', 'MODERATOR']), getAdminHelperQueue);
router.patch(
  '/users/:id/helper-verification',
  requireRole(['ADMIN', 'MODERATOR']),
  adminModerationLimiter,
  updateHelperVerificationByAdmin
);

// Strictly ADMIN endpoints
router.get('/users', requireRole(['ADMIN']), getAdminUsers);
router.get('/users/:id/login-history', requireRole(['ADMIN']), getAdminUserLoginHistory);
router.get('/users/:id/activity', requireRole(['ADMIN']), getAdminUserActivityHistoryController);
router.get('/activity/summary', requireRole(['ADMIN']), getAdminActivitySummaryController);
router.patch('/users/:id/role', requireRole(['ADMIN']), adminModerationLimiter, updateUserRoleByAdmin);
router.get('/channels-status', requireRole(['ADMIN']), getAdminChannelsStatus);

export default router;

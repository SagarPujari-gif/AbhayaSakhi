import { Router, Request } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import { requireAuth } from '../middlewares/auth.middleware';
import { requireRole } from '../middlewares/role.middleware';
import {
  deleteOwnSafetyReportController,
  getGeocodeSearchController,
  getOsmSafetyFacilitiesController,
  getMySafetyReportsController,
  getSafeExitRouteController,
  getSafetyMapHeatmapController,
  getSafetyMapReportsController,
  patchModerateSafetyReportController,
  postCreateSafetyReportController,
} from '../controllers/safetyMap.controller';

const router = Router();

const userKey = (req: Request): string =>
  String((req as any).userId || req.ip || 'unknown');

const reportCreateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 20,
  keyGenerator: userKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'error', error: 'Too many community safety reports submitted recently.' },
});

const osmToolLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: (req) => String(req.ip || 'unknown'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'error', error: 'Too many map search/routing requests. Wait a moment.' },
});

// Public map intelligence & OpenStreetMap helpers
router.get('/reports', getSafetyMapReportsController);
router.get('/heatmap', osmToolLimiter, getSafetyMapHeatmapController);
router.get('/geocode', osmToolLimiter, getGeocodeSearchController);
router.get('/facilities', osmToolLimiter, getOsmSafetyFacilitiesController);
router.get('/route', osmToolLimiter, getSafeExitRouteController);

// Authenticated report submission & withdrawal
router.get('/my-reports', requireAuth, getMySafetyReportsController);
router.post('/reports', requireAuth, reportCreateLimiter, postCreateSafetyReportController);
router.delete('/reports/:id', requireAuth, deleteOwnSafetyReportController);

// Moderator / Admin review endpoint
router.patch(
  '/reports/:id/moderation',
  requireAuth,
  requireRole(['MODERATOR', 'ADMIN']),
  patchModerateSafetyReportController
);

export default router;

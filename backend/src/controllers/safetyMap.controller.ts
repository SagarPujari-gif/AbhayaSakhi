import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env';
import { extractAuthToken } from '../middlewares/auth.middleware';
import { findUserById } from '../models/user.model';
import {
  createCommunitySafetyReport,
  deleteOwnPendingSafetyReport,
  getCommunitySafetyHeatmap,
  listMySafetyReports,
  listPublicSafetyReports,
  moderateCommunitySafetyReport,
} from '../models/safetyMap.model';
import {
  lookupOsmSafetyFacilities,
  lookupSafeExitWalkingRoute,
  OsmFacilityCategory,
  searchPlacesNominatim,
} from '../services/osmSafety.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createReportSchema = z.object({
  category: z.enum([
    'STREETLIGHT',
    'BUS_STOP',
    'PATHWAY',
    'ISOLATED_STRETCH',
    'PUBLIC_TRANSIT',
    'CROWDED_HUB',
  ]),
  title: z
    .string({ required_error: 'Short hazard title is required' })
    .trim()
    .min(3, 'Title must be at least 3 characters')
    .max(140, 'Title cannot exceed 140 characters'),
  description: z
    .string({ required_error: 'Description is required' })
    .trim()
    .min(10, 'Please provide at least 10 characters describing the public space hazard')
    .max(600, 'Description cannot exceed 600 characters'),
  areaLabel: z
    .string({ required_error: 'Public street, landmark, or area name is required' })
    .trim()
    .min(2, 'Area label must be at least 2 characters')
    .max(160, 'Area label cannot exceed 160 characters'),
  lat: z.coerce.number().min(-90, 'Latitude out of range').max(90, 'Latitude out of range'),
  lng: z.coerce.number().min(-180, 'Longitude out of range').max(180, 'Longitude out of range'),
});

const moderationSchema = z.object({
  moderationStatus: z.enum([
    'PENDING_REVIEW',
    'UNDER_REVIEW',
    'VERIFIED_FINDING',
    'RESOLVED_BY_CIVIC',
    'DISMISSED',
  ]),
  safetyGuidance: z.string().trim().max(500).optional().nullable(),
});

const getOptionalAuthContext = async (
  req: Request
): Promise<{ userId: string | null; role: string | null }> => {
  try {
    const { token } = extractAuthToken(req);
    if (!token) return { userId: null, role: null };
    const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as {
      sub?: string;
      tv?: number;
    };
    if (typeof decoded?.sub !== 'string') return { userId: null, role: null };
    const user = await findUserById(decoded.sub);
    if (!user || !user.is_verified) return { userId: null, role: null };
    if (typeof decoded.tv === 'number' && decoded.tv !== user.token_version) {
      return { userId: null, role: null };
    }
    return { userId: user.id, role: user.role };
  } catch {
    return { userId: null, role: null };
  }
};

// -----------------------------------------------------------------
// Public Safety Map Queries & OpenStreetMap Tools
// -----------------------------------------------------------------

export const getSafetyMapReportsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category : 'ALL';
    const moderationRaw = typeof req.query.moderation === 'string' ? req.query.moderation : 'ALL_VISIBLE';
    const moderationGroup =
      moderationRaw === 'COMMUNITY_CONCERN' || moderationRaw === 'MODERATOR_REVIEWED'
        ? moderationRaw
        : 'ALL_VISIBLE';

    const daysParam = typeof req.query.days === 'string' ? Number(req.query.days) : NaN;
    const days = Number.isFinite(daysParam) && daysParam > 0 && daysParam <= 365 ? daysParam : null;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;

    let bbox: { minLat: number; minLng: number; maxLat: number; maxLng: number } | null = null;
    if (typeof req.query.bbox === 'string') {
      const parts = req.query.bbox.split(',').map(Number);
      if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
        bbox = { minLat: parts[0], minLng: parts[1], maxLat: parts[2], maxLng: parts[3] };
      }
    }

    const { userId: currentUserId, role: currentUserRole } = await getOptionalAuthContext(req);
    const data = await listPublicSafetyReports({
      category,
      moderationGroup,
      days,
      search,
      bbox,
      currentUserId,
      currentUserRole,
    });

    res.status(200).json({
      status: 'ok',
      ...data,
      disclaimer:
        'Public community reports are moderator-reviewed civic observations and do not represent confirmed official crime statistics.',
    });
  } catch (err) {
    next(err);
  }
};

export const getSafetyMapHeatmapController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const categoryRaw = typeof req.query.category === 'string' ? req.query.category : 'ALL';
    const allowedCategories = new Set([
      'ALL',
      'STREETLIGHT',
      'BUS_STOP',
      'PATHWAY',
      'ISOLATED_STRETCH',
      'PUBLIC_TRANSIT',
      'CROWDED_HUB',
    ]);
    const category = allowedCategories.has(categoryRaw) ? categoryRaw : 'ALL';

    const daysParam = typeof req.query.days === 'string' ? Number(req.query.days) : NaN;
    const days = Number.isFinite(daysParam) && daysParam > 0 && daysParam <= 365 ? daysParam : null;

    const latParam = typeof req.query.lat === 'string' ? Number(req.query.lat) : NaN;
    const lngParam = typeof req.query.lng === 'string' ? Number(req.query.lng) : NaN;
    const radiusParam = typeof req.query.radius === 'string' ? Number(req.query.radius) : NaN;

    if (
      (req.query.lat !== undefined || req.query.lng !== undefined) &&
      (!Number.isFinite(latParam) ||
        !Number.isFinite(lngParam) ||
        latParam < -90 ||
        latParam > 90 ||
        lngParam < -180 ||
        lngParam > 180)
    ) {
      res.status(400).json({ status: 'error', error: 'Invalid lat/lng coordinates for heatmap.' });
      return;
    }

    let bbox: { minLat: number; minLng: number; maxLat: number; maxLng: number } | null = null;
    if (typeof req.query.bbox === 'string') {
      const parts = req.query.bbox.split(',').map(Number);
      if (
        parts.length === 4 &&
        parts.every((n) => Number.isFinite(n)) &&
        parts[0] >= -90 &&
        parts[2] <= 90 &&
        parts[0] <= parts[2] &&
        parts[1] >= -180 &&
        parts[3] <= 180 &&
        parts[1] <= parts[3]
      ) {
        bbox = { minLat: parts[0], minLng: parts[1], maxLat: parts[2], maxLng: parts[3] };
      } else {
        res.status(400).json({ status: 'error', error: 'Invalid bbox parameter.' });
        return;
      }
    }

    const cellSizeParam = typeof req.query.cellSize === 'string' ? Number(req.query.cellSize) : NaN;
    const cellSizeDegrees = Number.isFinite(cellSizeParam) ? cellSizeParam : null;

    const heatmap = await getCommunitySafetyHeatmap({
      lat: Number.isFinite(latParam) ? latParam : null,
      lng: Number.isFinite(lngParam) ? lngParam : null,
      radiusMeters: Number.isFinite(radiusParam) ? radiusParam : null,
      bbox,
      category,
      days,
      cellSizeDegrees,
    });

    res.status(200).json({
      status: 'ok',
      ...heatmap,
    });
  } catch (err) {
    next(err);
  }
};

export const getMySafetyReportsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const reports = await listMySafetyReports(userId);
    res.status(200).json({ status: 'ok', reports });
  } catch (err) {
    next(err);
  }
};

export const postCreateSafetyReportController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const parsed = createReportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        status: 'error',
        error: parsed.error.issues[0]?.message || 'Validation failed',
      });
      return;
    }

    const report = await createCommunitySafetyReport(userId, parsed.data);
    res.status(201).json({
      status: 'ok',
      message: 'Community safety concern submitted for moderation review.',
      report,
    });
  } catch (err) {
    next(err);
  }
};

export const deleteOwnSafetyReportController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as any).userId as string;
    const reportId = req.params.id;
    if (!UUID_REGEX.test(reportId)) {
      res.status(400).json({ status: 'error', error: 'Invalid report ID' });
      return;
    }

    const result = await deleteOwnPendingSafetyReport(userId, reportId);
    if (!result.deleted) {
      res.status(400).json({ status: 'error', error: result.error });
      return;
    }
    res.status(200).json({ status: 'ok', message: 'Pending safety report withdrawn.' });
  } catch (err) {
    next(err);
  }
};

export const patchModerateSafetyReportController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const moderatorId = (req as any).userId as string;
    const reportId = req.params.id;
    if (!UUID_REGEX.test(reportId)) {
      res.status(400).json({ status: 'error', error: 'Invalid report ID' });
      return;
    }

    const parsed = moderationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ status: 'error', error: 'Invalid moderation payload' });
      return;
    }

    const updated = await moderateCommunitySafetyReport({
      reportId,
      moderatorId,
      moderationStatus: parsed.data.moderationStatus,
      safetyGuidance: parsed.data.safetyGuidance,
    });
    if (!updated) {
      res.status(404).json({ status: 'error', error: 'Report not found' });
      return;
    }
    res.status(200).json({ status: 'ok', report: updated });
  } catch (err) {
    next(err);
  }
};

/**
 * Proxy OpenStreetMap Nominatim location/address search safely with caching & explicit User-Agent.
 */
export const getGeocodeSearchController = async (
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 160) {
    res.status(400).json({ status: 'error', error: 'Enter 2 to 160 characters to search.' });
    return;
  }

  const latParam = typeof req.query.lat === 'string' ? Number(req.query.lat) : NaN;
  const lngParam = typeof req.query.lng === 'string' ? Number(req.query.lng) : NaN;
  const countryCode =
    typeof req.query.countryCode === 'string' && /^[a-zA-Z]{2}$/.test(req.query.countryCode.trim())
      ? req.query.countryCode.trim().toLowerCase()
      : null;

  const outcome = await searchPlacesNominatim(q, {
    originLat: Number.isFinite(latParam) ? latParam : null,
    originLng: Number.isFinite(lngParam) ? lngParam : null,
    countryCode,
  });
  if (!outcome.ok) {
    res.status(502).json({
      status: 'error',
      error: outcome.error,
    });
    return;
  }

  res.status(200).json({
    status: 'ok',
    provider: 'OpenStreetMap Nominatim',
    results: outcome.results,
  });
};

/**
 * Fetch real nearby public safety infrastructure (police stations, hospitals, pharmacies, transit)
 * from OpenStreetMap Overpass mirrors with caching, retry/backoff, and circuit cooldown.
 * Never fabricates facilities and never leaks raw HTTP 502 status strings to the UI.
 */
const ALLOWED_FACILITY_CATEGORIES = new Set<OsmFacilityCategory>([
  'BUS_STOP',
  'POLICE',
  'HOSPITAL',
  'PHARMACY',
  'TOILET',
  'TRANSIT_RAIL',
  'PETROL',
  'PUBLIC_BUILDING',
]);

export const getOsmSafetyFacilitiesController = async (
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const radius = Math.min(Math.max(Number(req.query.radius) || 2000, 300), 5000);
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const rawCategory =
    typeof req.query.category === 'string' ? req.query.category.trim().toUpperCase() : 'ALL';
  const category: OsmFacilityCategory | 'ALL' = ALLOWED_FACILITY_CATEGORIES.has(
    rawCategory as OsmFacilityCategory
  )
    ? (rawCategory as OsmFacilityCategory)
    : 'ALL';

  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    res.status(400).json({ status: 'error', error: 'Valid lat and lng coordinates are required.' });
    return;
  }

  const result = await lookupOsmSafetyFacilities({
    lat,
    lng,
    radius,
    category,
    forceRefresh,
  });

  res.status(200).json({
    status: 'ok',
    available: result.available,
    cached: result.cached,
    stale: result.stale,
    retryable: result.retryable,
    source: result.source,
    fetchedAt: result.fetchedAt,
    category,
    radius,
    facilities: result.facilities,
    reason: result.notice,
    disclaimer:
      'Public facilities are mapped directly from OpenStreetMap. Listing a facility does not certify it as a verified safe space or AbhayaSakhi helper partner.',
  });
};

/**
 * Fetch real walking navigation route from OpenStreetMap OSRM router.
 * Explicitly returns a navigation suggestion disclaimer (never invents safety scores).
 */
export const getSafeExitRouteController = async (
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  const fromLat = Number(req.query.fromLat);
  const fromLng = Number(req.query.fromLng);
  const toLat = Number(req.query.toLat);
  const toLng = Number(req.query.toLng);

  if (
    !Number.isFinite(fromLat) ||
    !Number.isFinite(fromLng) ||
    !Number.isFinite(toLat) ||
    !Number.isFinite(toLng)
  ) {
    res.status(400).json({ status: 'error', error: 'Valid origin and destination coordinates are required.' });
    return;
  }

  const modeRaw = typeof req.query.mode === 'string' ? req.query.mode.toUpperCase() : 'WALKING';
  const mode = modeRaw === 'BIKE' || modeRaw === 'CAR' ? modeRaw : 'WALKING';
  const outcome = await lookupSafeExitWalkingRoute({ fromLat, fromLng, toLat, toLng, mode });
  if (!outcome.ok) {
    res.status(outcome.statusCode).json({
      status: 'error',
      error: outcome.error,
    });
    return;
  }

  res.status(200).json({
    status: 'ok',
    provider: outcome.provider,
    distanceMeters: outcome.distanceMeters,
    durationSeconds: outcome.durationSeconds,
    coordinates: outcome.coordinates,
    disclaimer: outcome.disclaimer,
  });
};

import { pool } from '../config/database';
import { recordUserActivity } from './workspace.model';

export type SafetyReportCategory =
  | 'STREETLIGHT'
  | 'BUS_STOP'
  | 'PATHWAY'
  | 'ISOLATED_STRETCH'
  | 'PUBLIC_TRANSIT'
  | 'CROWDED_HUB';

export type SafetyModerationStatus =
  | 'PENDING_REVIEW'
  | 'UNDER_REVIEW'
  | 'VERIFIED_FINDING'
  | 'RESOLVED_BY_CIVIC'
  | 'DISMISSED';

/**
 * Public-safe community report DTO.
 * Strictly NEVER includes reporter user_id, name, email, or phone number.
 */
export interface PublicSafetyReportDTO {
  id: string;
  category: SafetyReportCategory;
  title: string;
  description: string;
  areaLabel: string;
  lat: number;
  lng: number;
  moderationStatus: SafetyModerationStatus;
  isReviewed: boolean;
  safetyGuidance: string;
  reportedAt: string;
  updatedAt: string;
  isOwner?: boolean;
}

const DEFAULT_SAFETY_GUIDANCE: Record<SafetyReportCategory, string> = {
  STREETLIGHT:
    'Community concern regarding lighting visibility. Prefer well-lit adjacent corridors when commuting after dark.',
  BUS_STOP:
    'Community concern near a transit stop. Share live journey updates with a trusted contact while waiting.',
  PATHWAY:
    'Physical walkway or footpath concern reported by community users. Exercise caution for obstructions or blind spots.',
  ISOLATED_STRETCH:
    'Stretch reported as quiet or low-footfall during certain hours. Consider sharing Journey Guardian updates along this segment.',
  PUBLIC_TRANSIT:
    'Public transit boarding or station corridor observation submitted for civic visibility.',
  CROWDED_HUB:
    'High-density commuter hub observation submitted for infrastructure or transit awareness.',
};

interface ReportRow {
  id: string;
  user_id: string;
  category: SafetyReportCategory;
  title: string;
  description: string;
  area_label: string;
  lat: number;
  lng: number;
  moderation_status: SafetyModerationStatus;
  safety_guidance: string | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const mapPublicReport = (row: ReportRow, currentUserId?: string | null): PublicSafetyReportDTO => ({
  id: row.id,
  category: row.category,
  title: row.title,
  description: row.description,
  areaLabel: row.area_label,
  // Quantize public coordinates (~11m grid) so approximate street/area context is preserved without pinpoint PII
  lat: Number(Number(row.lat).toFixed(4)),
  lng: Number(Number(row.lng).toFixed(4)),
  moderationStatus: row.moderation_status,
  isReviewed: row.moderation_status === 'VERIFIED_FINDING' || row.moderation_status === 'RESOLVED_BY_CIVIC',
  safetyGuidance: row.safety_guidance || DEFAULT_SAFETY_GUIDANCE[row.category],
  reportedAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
  ...(currentUserId ? { isOwner: row.user_id === currentUserId } : {}),
});

export const getPublicSafetyReportCount = async (): Promise<number> => {
  const res = await pool.query<{ count: string }>(
    `SELECT count(*) FROM community_safety_reports WHERE moderation_status IN ('VERIFIED_FINDING', 'RESOLVED_BY_CIVIC')`
  );
  return parseInt(res.rows[0]?.count ?? '0', 10);
};

export const listPublicSafetyReports = async (params: {
  category?: string;
  moderationGroup?: 'ALL_VISIBLE' | 'COMMUNITY_CONCERN' | 'MODERATOR_REVIEWED';
  days?: number | null;
  search?: string;
  bbox?: { minLat: number; minLng: number; maxLat: number; maxLng: number } | null;
  currentUserId?: string | null;
  currentUserRole?: string | null;
  limit?: number;
}): Promise<{
  reports: PublicSafetyReportDTO[];
  summary: {
    total: number;
    communityConcerns: number;
    moderatorReviewed: number;
  };
}> => {
  const conditions: string[] = [];
  const values: any[] = [];
  let idx = 1;
  const isStaffModerator = params.currentUserRole === 'MODERATOR' || params.currentUserRole === 'ADMIN';

  if (isStaffModerator) {
    conditions.push(`moderation_status <> 'DISMISSED'`);
  } else if (params.currentUserId) {
    // Public visitors and standard users only see moderator-approved reports plus their own non-dismissed submissions.
    conditions.push(
      `(moderation_status IN ('VERIFIED_FINDING', 'RESOLVED_BY_CIVIC') OR (user_id = $${idx++} AND moderation_status <> 'DISMISSED'))`
    );
    values.push(params.currentUserId);
  } else {
    conditions.push(`moderation_status IN ('VERIFIED_FINDING', 'RESOLVED_BY_CIVIC')`);
  }

  if (params.category && params.category !== 'ALL') {
    conditions.push(`category = $${idx++}`);
    values.push(params.category);
  }

  if (params.moderationGroup === 'COMMUNITY_CONCERN') {
    if (isStaffModerator) {
      conditions.push(`moderation_status IN ('PENDING_REVIEW', 'UNDER_REVIEW')`);
    } else if (params.currentUserId) {
      conditions.push(`user_id = $${idx++} AND moderation_status IN ('PENDING_REVIEW', 'UNDER_REVIEW')`);
      values.push(params.currentUserId);
    } else {
      conditions.push(`FALSE`);
    }
  } else if (params.moderationGroup === 'MODERATOR_REVIEWED') {
    conditions.push(`moderation_status IN ('VERIFIED_FINDING', 'RESOLVED_BY_CIVIC')`);
  }

  if (params.days && params.days > 0) {
    conditions.push(`created_at >= NOW() - make_interval(days => $${idx++}::int)`);
    values.push(params.days);
  }

  if (params.search && params.search.trim().length > 0) {
    conditions.push(`(title ILIKE $${idx} OR area_label ILIKE $${idx} OR description ILIKE $${idx})`);
    values.push(`%${params.search.trim()}%`);
    idx++;
  }

  if (params.bbox) {
    conditions.push(
      `lat BETWEEN $${idx++} AND $${idx++} AND lng BETWEEN $${idx++} AND $${idx++}`
    );
    values.push(params.bbox.minLat, params.bbox.maxLat, params.bbox.minLng, params.bbox.maxLng);
  }

  const limit = Math.min(Math.max(params.limit ?? 300, 1), 500);
  values.push(limit);

  const res = await pool.query<ReportRow>(
    `SELECT id, user_id, category, title, description, area_label, lat, lng,
            moderation_status, safety_guidance, reviewed_at, created_at, updated_at
     FROM community_safety_reports
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC
     LIMIT $${idx}`,
    values
  );

  const reports = res.rows.map((r) => mapPublicReport(r, params.currentUserId));
  const moderatorReviewed = reports.filter((r) => r.isReviewed).length;
  return {
    reports,
    summary: {
      total: reports.length,
      communityConcerns: reports.length - moderatorReviewed,
      moderatorReviewed,
    },
  };
};

export const createCommunitySafetyReport = async (
  userId: string,
  params: {
    category: SafetyReportCategory;
    title: string;
    description: string;
    areaLabel: string;
    lat: number;
    lng: number;
  }
): Promise<PublicSafetyReportDTO> => {
  const res = await pool.query<ReportRow>(
    `INSERT INTO community_safety_reports (
       user_id, category, title, description, area_label, lat, lng, moderation_status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING_REVIEW')
     RETURNING id, user_id, category, title, description, area_label, lat, lng,
               moderation_status, safety_guidance, reviewed_at, created_at, updated_at`,
    [
      userId,
      params.category,
      params.title.trim(),
      params.description.trim(),
      params.areaLabel.trim(),
      Number(params.lat.toFixed(6)),
      Number(params.lng.toFixed(6)),
    ]
  );

  await recordUserActivity({
    userId,
    category: 'REPORT',
    title: 'Submitted community safety concern',
    detail: `${params.category}: ${params.areaLabel.trim()}`,
  });

  return mapPublicReport(res.rows[0], userId);
};

export const deleteOwnPendingSafetyReport = async (
  userId: string,
  reportId: string
): Promise<{ deleted: boolean; error?: string }> => {
  const check = await pool.query<{ moderation_status: SafetyModerationStatus }>(
    `SELECT moderation_status FROM community_safety_reports WHERE id = $1 AND user_id = $2`,
    [reportId, userId]
  );
  if (check.rows.length === 0) {
    return { deleted: false, error: 'Safety report not found or not owned by you.' };
  }
  if (check.rows[0].moderation_status !== 'PENDING_REVIEW') {
    return {
      deleted: false,
      error: 'Only unreviewed reports can be withdrawn by the reporter.',
    };
  }
  await pool.query(`DELETE FROM community_safety_reports WHERE id = $1 AND user_id = $2`, [
    reportId,
    userId,
  ]);
  return { deleted: true };
};

export const moderateCommunitySafetyReport = async (params: {
  reportId: string;
  moderatorId: string;
  moderationStatus: SafetyModerationStatus;
  safetyGuidance?: string | null;
}): Promise<PublicSafetyReportDTO | null> => {
  const res = await pool.query<ReportRow>(
    `UPDATE community_safety_reports
     SET moderation_status = $1,
         safety_guidance = COALESCE($2, safety_guidance),
         reviewed_by = $3,
         reviewed_at = NOW(),
         updated_at = NOW()
     WHERE id = $4
     RETURNING id, user_id, category, title, description, area_label, lat, lng,
               moderation_status, safety_guidance, reviewed_at, created_at, updated_at`,
    [
      params.moderationStatus,
      params.safetyGuidance !== undefined ? params.safetyGuidance : null,
      params.moderatorId,
      params.reportId,
    ]
  );
  return res.rows[0] ? mapPublicReport(res.rows[0]) : null;
};

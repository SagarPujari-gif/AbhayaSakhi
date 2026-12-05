import { Request } from 'express';
import { pool } from '../config/database';

export type ActivityEventType =
  | 'SIGN_IN'
  | 'APP_OPEN'
  | 'APP_RESUME'
  | 'APP_BACKGROUND'
  | 'SIGN_OUT'
  | 'SESSION_EXPIRED'
  | 'SESSION_RESTORED';

export type ActivityPlatform = 'WEB' | 'ANDROID_APK';

export interface UserActivityEventDTO {
  id: string;
  userId: string;
  sessionId: string | null;
  eventType: ActivityEventType;
  platform: ActivityPlatform;
  details: string | null;
  createdAt: string;
}

export interface AdminActivitySummaryDTO {
  registeredUsers: number;
  usersActiveToday: number;
  signInsToday: number;
  appOpensToday: number;
  activeRecentSessions: number;
  webEventsToday: number;
  androidEventsToday: number;
}

export const detectPlatformFromRequest = (req: Request): ActivityPlatform => {
  const ua = String(req.headers['user-agent'] || '');
  return ua.includes('AbhayaSakhiAndroid') ? 'ANDROID_APK' : 'WEB';
};

export const recordUserActivityEvent = async (params: {
  userId: string;
  eventType: ActivityEventType;
  platform: ActivityPlatform;
  sessionId?: string | null;
  clientEventId?: string | null;
  details?: string | null;
}): Promise<{ recorded: boolean; duplicate?: boolean }> => {
  const sessionId = params.sessionId ? params.sessionId.slice(0, 64) : null;
  const clientEventId = params.clientEventId ? params.clientEventId.slice(0, 64) : null;
  const details = params.details ? params.details.slice(0, 200) : null;

  try {
    if (sessionId) {
      if (params.eventType === 'SIGN_OUT' || params.eventType === 'SESSION_EXPIRED') {
        await pool.query(
          `UPDATE user_sessions
           SET last_activity_at = NOW(), ended_at = NOW(), end_reason = $2
           WHERE session_id = $1 AND user_id = $3`,
          [sessionId, params.eventType, params.userId]
        );
      } else {
        await pool.query(
          `INSERT INTO user_sessions (session_id, user_id, platform, started_at, last_activity_at)
           VALUES ($1, $2, $3, NOW(), NOW())
           ON CONFLICT (session_id) DO UPDATE
           SET last_activity_at = NOW()`,
          [sessionId, params.userId, params.platform]
        );
      }
    }

    const res = await pool.query(
      `INSERT INTO user_activity_events (user_id, session_id, event_type, platform, client_event_id, details)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, client_event_id) WHERE client_event_id IS NOT NULL DO NOTHING`,
      [params.userId, sessionId, params.eventType, params.platform, clientEventId, details]
    );
    return { recorded: (res.rowCount ?? 0) > 0, duplicate: (res.rowCount ?? 0) === 0 };
  } catch (err: any) {
    if (err?.code === '42P01') {
      return { recorded: false };
    }
    throw err;
  }
};

export const getAdminActivitySummary = async (): Promise<AdminActivitySummaryDTO> => {
  try {
    const usersRes = await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM users`);
    const registeredUsers = parseInt(usersRes.rows[0]?.count ?? '0', 10);

    const eventsRes = await pool.query<{
      users_active_today: string;
      sign_ins_today: string;
      app_opens_today: string;
      web_events_today: string;
      android_events_today: string;
    }>(
      `SELECT
         COUNT(DISTINCT user_id)::text AS users_active_today,
         COUNT(*) FILTER (WHERE event_type = 'SIGN_IN')::text AS sign_ins_today,
         COUNT(*) FILTER (WHERE event_type = 'APP_OPEN')::text AS app_opens_today,
         COUNT(*) FILTER (WHERE platform = 'WEB')::text AS web_events_today,
         COUNT(*) FILTER (WHERE platform = 'ANDROID_APK')::text AS android_events_today
       FROM user_activity_events
       WHERE created_at >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date AT TIME ZONE 'Asia/Kolkata'`
    );

    const sessRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM user_sessions
       WHERE ended_at IS NULL AND last_activity_at >= NOW() - INTERVAL '30 minutes'`
    );

    const row = eventsRes.rows[0];
    return {
      registeredUsers,
      usersActiveToday: parseInt(row?.users_active_today ?? '0', 10),
      signInsToday: parseInt(row?.sign_ins_today ?? '0', 10),
      appOpensToday: parseInt(row?.app_opens_today ?? '0', 10),
      activeRecentSessions: parseInt(sessRes.rows[0]?.count ?? '0', 10),
      webEventsToday: parseInt(row?.web_events_today ?? '0', 10),
      androidEventsToday: parseInt(row?.android_events_today ?? '0', 10),
    };
  } catch (err: any) {
    if (err?.code === '42P01') {
      return {
        registeredUsers: 0,
        usersActiveToday: 0,
        signInsToday: 0,
        appOpensToday: 0,
        activeRecentSessions: 0,
        webEventsToday: 0,
        androidEventsToday: 0,
      };
    }
    throw err;
  }
};

export const getUserActivityHistory = async (
  userId: string,
  filters?: {
    eventType?: string;
    platform?: string;
    limit?: number;
  }
): Promise<UserActivityEventDTO[]> => {
  const safeLimit = Math.min(Math.max(Math.round(filters?.limit || 50), 1), 200);
  const conditions: string[] = ['user_id = $1'];
  const values: any[] = [userId];
  let idx = 2;

  if (filters?.eventType && filters.eventType !== 'ALL') {
    conditions.push(`event_type = $${idx++}`);
    values.push(filters.eventType);
  }
  if (filters?.platform && filters.platform !== 'ALL') {
    conditions.push(`platform = $${idx++}`);
    values.push(filters.platform);
  }
  values.push(safeLimit);

  try {
    const res = await pool.query<{
      id: string;
      user_id: string;
      session_id: string | null;
      event_type: ActivityEventType;
      platform: ActivityPlatform;
      details: string | null;
      created_at: Date;
    }>(
      `SELECT id, user_id, session_id, event_type, platform, details, created_at
       FROM user_activity_events
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC
       LIMIT $${idx}`,
      values
    );
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      sessionId: r.session_id,
      eventType: r.event_type,
      platform: r.platform,
      details: r.details,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  } catch (err: any) {
    if (err?.code === '42P01') {
      return [];
    }
    throw err;
  }
};

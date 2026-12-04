import { Request, Response } from 'express';
import { testDbConnection } from '../config/database';

/**
 * GET /api/health
 * Confirms server liveness, live PostgreSQL connectivity, and application readiness.
 * Returns 200 when ready, or 503 when server is up but PostgreSQL is unavailable.
 * Never exposes database credentials, tokens, or environment secrets.
 */
export const getHealth = async (_req: Request, res: Response): Promise<void> => {
  const db = await testDbConnection();
  const ready = db.ok;
  const renderCommit = process.env.RENDER_GIT_COMMIT?.trim();

  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'degraded',
    service: 'AbhayaSakhi Backend API',
    version: '0.1.0',
    ...(renderCommit ? { commit: renderCommit.slice(0, 12) } : {}),
    server: 'running',
    database: db.ok ? 'connected' : 'disconnected',
    ready,
    databaseName: db.ok ? db.database : undefined,
    latencyMs: db.latencyMs,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
};

/**
 * GET /api/health/db
 * Dedicated PostgreSQL connectivity probe.
 */
export const getDbHealth = async (_req: Request, res: Response): Promise<void> => {
  const result = await testDbConnection();

  if (result.ok) {
    res.status(200).json({
      status: 'ok',
      database: 'connected',
      ready: true,
      message: result.message,
      databaseName: result.database,
      latencyMs: result.latencyMs,
      timestamp: result.timestamp,
    });
  } else {
    res.status(503).json({
      status: 'error',
      database: 'disconnected',
      ready: false,
      message: result.message,
      latencyMs: result.latencyMs,
      timestamp: new Date().toISOString(),
    });
  }
};

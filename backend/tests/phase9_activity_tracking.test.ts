import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import authRoutes from '../src/routes/auth.routes';
import adminRoutes from '../src/routes/admin.routes';
import { detectPlatformFromRequest } from '../src/models/activity.model';

describe('Phase 9: User Activity, Session & Platform Tracking', () => {
  it('defines additive migration 019_user_activity_tracking.sql without destructive statements', () => {
    const sqlPath = path.join(
      __dirname,
      '../src/db/migrations/019_user_activity_tracking.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS user_sessions'));
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS user_activity_events'));
    assert.ok(sql.includes('idx_user_activity_client_event_id'));
    assert.ok(!/DROP TABLE|TRUNCATE|DELETE FROM/i.test(sql));
  });

  it('distinguishes WEB vs ANDROID_APK from User-Agent safely', () => {
    assert.equal(
      detectPlatformFromRequest({
        headers: { 'user-agent': 'Mozilla/5.0 AbhayaSakhiAndroid/1.0' },
      } as any),
      'ANDROID_APK'
    );
    assert.equal(
      detectPlatformFromRequest({
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/130.0.0.0' },
      } as any),
      'WEB'
    );
  });

  it('enforces auth on POST /api/auth/activity and ADMIN RBAC on activity endpoints', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use('/api/admin', adminRoutes);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;

      const actRes = await fetch(`${base}/api/auth/activity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventType: 'APP_OPEN' }),
      });
      assert.ok(actRes.status === 401 || actRes.status === 403);

      const sumRes = await fetch(`${base}/api/admin/activity/summary`);
      assert.ok(sumRes.status === 401 || sumRes.status === 403);

      const histRes = await fetch(
        `${base}/api/admin/users/11111111-1111-4111-8111-111111111111/activity`
      );
      assert.ok(histRes.status === 401 || histRes.status === 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

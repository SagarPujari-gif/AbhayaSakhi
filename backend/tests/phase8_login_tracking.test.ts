import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import adminRoutes from '../src/routes/admin.routes';
import { toSafeUser, UserRow } from '../src/models/user.model';

describe('Phase 8: Admin User Login Analytics & Sign-in History', () => {
  it('defines additive migration 018_user_login_tracking.sql without destructive statements', () => {
    const sqlPath = path.join(
      __dirname,
      '../src/db/migrations/018_user_login_tracking.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS login_count'));
    assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS first_login_at'));
    assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS last_login_at'));
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS user_login_history'));
    assert.ok(!/DROP TABLE|TRUNCATE|DELETE FROM/i.test(sql));
  });

  it('maps loginCount, firstLoginAt, and lastLoginAt safely in toSafeUser', () => {
    const now = new Date('2026-12-05T00:00:00.000Z');
    const row = {
      id: '11111111-1111-4111-8111-111111111111',
      full_name: 'Test User',
      email: 'test@example.com',
      password_hash: 'secret',
      is_verified: true,
      email_verified_at: now,
      role: 'USER',
      phone_number: null,
      phone_verified: false,
      phone_verified_at: null,
      phone_sms_consent: false,
      phone_sms_consent_at: null,
      bio: null,
      profile_photo_url: null,
      terms_accepted_at: now,
      token_version: 0,
      password_updated_at: null,
      login_count: 3,
      first_login_at: now,
      last_login_at: now,
      created_at: now,
      updated_at: now,
    } as UserRow;

    const safe = toSafeUser(row);
    assert.equal(safe.loginCount, 3);
    assert.equal(safe.firstLoginAt, '2026-12-05T00:00:00.000Z');
    assert.equal(safe.lastLoginAt, '2026-12-05T00:00:00.000Z');
    assert.equal((safe as any).password_hash, undefined);
  });

  it('enforces ADMIN authorization on GET /api/admin/users/:id/login-history', async () => {
    const app = express();
    app.use('/api/admin', adminRoutes);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address() as { port: number };
      const res = await fetch(
        `http://127.0.0.1:${addr.port}/api/admin/users/11111111-1111-4111-8111-111111111111/login-history`
      );
      assert.ok(res.status === 401 || res.status === 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

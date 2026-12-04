import { after, afterEach, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import { env, getAppBaseUrl } from '../src/config/env';
import { errorHandler } from '../src/middlewares/error.middleware';
import {
  buildPoolConfig,
  isNeonOrSslRequiredUrl,
  NEON_COLD_START_TIMEOUT_MS,
  pool,
  resolveDatabaseSslConfig,
  sanitizeDbErrorMessage,
} from '../src/config/database';
import { discoverMigrationFiles, resolveMigrationsDir } from '../src/db/migrate';
import { backfillExistingAvatars } from '../src/db/backfillAvatars';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/middlewares/csrf.middleware';
import {
  detectImageMimeFromBuffer,
  MAX_FILE_SIZE_BYTES,
} from '../src/middlewares/upload.middleware';
import {
  executeSafeMonitorSweep,
  isJourneyMonitorRunning,
  startJourneyMonitor,
  stopJourneyMonitor,
} from '../src/services/journeyMonitor.service';
import { initializeDatabaseAndJourneyMonitor } from '../src/server';

const PNG_SAMPLE_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const JPEG_SAMPLE_HEADER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
]);

const WEBP_SAMPLE_HEADER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

interface InMemoryUserRecord {
  id: string;
  full_name: string;
  email: string;
  password_hash: string;
  is_verified: boolean;
  email_verified_at: Date | null;
  role: 'USER' | 'MODERATOR' | 'ADMIN';
  phone_number: string | null;
  phone_verified: boolean;
  phone_verified_at: Date | null;
  phone_sms_consent: boolean;
  phone_sms_consent_at: Date | null;
  bio: string | null;
  profile_photo_url: string | null;
  terms_accepted_at: Date | null;
  token_version: number;
  password_updated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface InMemoryAvatarRecord {
  user_id: string;
  mime_type: string;
  data: Buffer;
  size_bytes: number;
  updated_at: Date;
}

const createInMemoryAvatarDb = (seedUsers: InMemoryUserRecord[]) => {
  const users = new Map<string, InMemoryUserRecord>(seedUsers.map((u) => [u.id, { ...u }]));
  const avatars = new Map<string, InMemoryAvatarRecord>();
  let clockOffsetMs = 1000;

  const runQuery = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
      return { rows: [] };
    }

    if (normalized.includes('FROM users WHERE id = $1 FOR UPDATE') || normalized.includes('FROM users WHERE id = $1')) {
      const userId = String(params[0]);
      const user = users.get(userId);
      return { rows: user ? [{ ...user }] : [] };
    }

    if (normalized.includes("FROM users WHERE profile_photo_url LIKE '/uploads/avatars/%'")) {
      const matched = Array.from(users.values())
        .filter((u) => typeof u.profile_photo_url === 'string' && u.profile_photo_url.startsWith('/uploads/avatars/'))
        .map((u) => ({ id: u.id, profile_photo_url: u.profile_photo_url! }));
      return { rows: matched };
    }

    if (normalized.startsWith('INSERT INTO user_avatars')) {
      const userId = String(params[0]);
      const mimeType = String(params[1]);
      const data = Buffer.from(params[2] as Buffer);
      const sizeBytes = Number(params[3]);
      clockOffsetMs += 1000;
      const updatedAt = new Date(1796300000000 + clockOffsetMs);
      avatars.set(userId, {
        user_id: userId,
        mime_type: mimeType,
        data,
        size_bytes: sizeBytes,
        updated_at: updatedAt,
      });
      return { rows: [{ updated_at: updatedAt }] };
    }

    if (normalized.startsWith('UPDATE users SET profile_photo_url = $1')) {
      const nextUrl = params[0] === null ? null : String(params[0]);
      const userId = String(params[1]);
      const existing = users.get(userId);
      if (!existing) return { rows: [] };
      const updated: InMemoryUserRecord = {
        ...existing,
        profile_photo_url: nextUrl,
        updated_at: new Date(),
      };
      users.set(userId, updated);
      return { rows: [{ ...updated }] };
    }

    if (normalized.startsWith('DELETE FROM user_avatars WHERE user_id = $1')) {
      avatars.delete(String(params[0]));
      return { rows: [] };
    }

    if (normalized.startsWith('UPDATE users SET profile_photo_url = NULL')) {
      const userId = String(params[0]);
      const existing = users.get(userId);
      if (!existing) return { rows: [] };
      const updated: InMemoryUserRecord = {
        ...existing,
        profile_photo_url: null,
        updated_at: new Date(),
      };
      users.set(userId, updated);
      return { rows: [{ ...updated }] };
    }

    if (normalized.includes('FROM user_avatars WHERE user_id = $1')) {
      const row = avatars.get(String(params[0]));
      return { rows: row ? [{ ...row, data: Buffer.from(row.data) }] : [] };
    }

    if (normalized.includes('INSERT INTO user_activity_logs')) {
      return { rows: [] };
    }

    return { rows: [] };
  };

  return {
    users,
    avatars,
    dbPool: {
      query: ((sql: string, params?: unknown[]) => runQuery(sql, params)) as any,
      connect: async () =>
        ({
          query: (sql: string, params?: unknown[]) => runQuery(sql, params),
          release: () => {},
        }) as any,
    },
  };
};

const signSessionCookie = (userId: string, tokenVersion = 1): string =>
  jwt.sign({ sub: userId, tv: tokenVersion }, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h',
  });

describe('Phase 3: Production Readiness (Avatars, Neon SSL, Monitor Startup, Migrations)', () => {
  const OWNER_ID = '11111111-1111-4111-8111-111111111111';
  const OTHER_ID = '22222222-2222-4222-8222-222222222222';
  const ADMIN_ID = '33333333-3333-4333-8333-333333333333';

  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const app = createApp({
      nodeEnv: 'development',
      corsOrigin: 'http://localhost:5173',
      appBaseUrl: 'http://localhost:5173',
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(() => {
    stopJourneyMonitor();
    mock.restoreAll();
  });

  after(async () => {
    stopJourneyMonitor();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('supports authenticated avatar upload, retrieval with ETag/Cache-Control, replacement, and deletion in PostgreSQL', async () => {
    const now = new Date('2026-12-03T08:00:00.000Z');
    const store = createInMemoryAvatarDb([
      {
        id: OWNER_ID,
        full_name: 'Asha Owner',
        email: 'asha@example.com',
        password_hash: 'hash',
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
        token_version: 1,
        password_updated_at: null,
        created_at: now,
        updated_at: now,
      },
      {
        id: OTHER_ID,
        full_name: 'Other User',
        email: 'other@example.com',
        password_hash: 'hash',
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
        token_version: 1,
        password_updated_at: null,
        created_at: now,
        updated_at: now,
      },
      {
        id: ADMIN_ID,
        full_name: 'Admin User',
        email: 'admin@example.com',
        password_hash: 'hash',
        is_verified: true,
        email_verified_at: now,
        role: 'ADMIN',
        phone_number: null,
        phone_verified: false,
        phone_verified_at: null,
        phone_sms_consent: false,
        phone_sms_consent_at: null,
        bio: null,
        profile_photo_url: null,
        terms_accepted_at: now,
        token_version: 1,
        password_updated_at: null,
        created_at: now,
        updated_at: now,
      },
    ]);

    mock.method(pool, 'query', store.dbPool.query);
    mock.method(pool, 'connect', store.dbPool.connect);

    const ownerToken = signSessionCookie(OWNER_ID);
    const otherToken = signSessionCookie(OTHER_ID);
    const adminToken = signSessionCookie(ADMIN_ID);
    const csrfToken = crypto.randomBytes(32).toString('hex');

    // 1. Upload PNG avatar
    const form1 = new FormData();
    form1.append('photo', new Blob([PNG_SAMPLE_HEADER], { type: 'image/png' }), 'avatar.png');

    const uploadRes1 = await fetch(`${baseUrl}/api/profile/me/photo`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        Cookie: `${SESSION_COOKIE_NAME}=${ownerToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
        'X-CSRF-Token': csrfToken,
      },
      body: form1,
    });
    assert.equal(uploadRes1.status, 200);
    const uploadJson1 = (await uploadRes1.json()) as { user: { profilePhotoUrl: string } };
    assert.match(uploadJson1.user.profilePhotoUrl, new RegExp(`^/api/profile/avatars/${OWNER_ID}\\?v=\\d+$`));

    const stored1 = store.avatars.get(OWNER_ID);
    assert(stored1, 'Expected avatar record in user_avatars');
    assert.equal(stored1.mime_type, 'image/png');
    assert.equal(stored1.size_bytes, PNG_SAMPLE_HEADER.length);
    assert.equal(Buffer.compare(stored1.data, PNG_SAMPLE_HEADER), 0);

    // 2. Auth guards on retrieval
    const unauthGet = await fetch(`${baseUrl}${uploadJson1.user.profilePhotoUrl}`);
    assert.equal(unauthGet.status, 401);

    const otherUserGet = await fetch(`${baseUrl}${uploadJson1.user.profilePhotoUrl}`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${otherToken}` },
    });
    assert.equal(otherUserGet.status, 403);

    const adminGet = await fetch(`${baseUrl}${uploadJson1.user.profilePhotoUrl}`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(adminGet.status, 200);

    // 3. Owner retrieval with headers & ETag 304
    const ownerGet = await fetch(`${baseUrl}${uploadJson1.user.profilePhotoUrl}`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${ownerToken}` },
    });
    assert.equal(ownerGet.status, 200);
    assert.equal(ownerGet.headers.get('content-type'), 'image/png');
    assert.equal(ownerGet.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(ownerGet.headers.get('x-content-type-options'), 'nosniff');
    const etag1 = ownerGet.headers.get('etag');
    assert(etag1 && etag1.startsWith('"avatar-'), 'Expected ETag header');
    const bytes1 = Buffer.from(await ownerGet.arrayBuffer());
    assert.equal(Buffer.compare(bytes1, PNG_SAMPLE_HEADER), 0);

    const notModifiedGet = await fetch(`${baseUrl}${uploadJson1.user.profilePhotoUrl}`, {
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${ownerToken}`,
        'If-None-Match': etag1,
      },
    });
    assert.equal(notModifiedGet.status, 304);

    // 4. Replace avatar with WebP
    const form2 = new FormData();
    form2.append('photo', new Blob([WEBP_SAMPLE_HEADER], { type: 'image/webp' }), 'new-photo.webp');
    const replaceRes = await fetch(`${baseUrl}/api/profile/me/photo`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        Cookie: `${SESSION_COOKIE_NAME}=${ownerToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
        'X-CSRF-Token': csrfToken,
      },
      body: form2,
    });
    assert.equal(replaceRes.status, 200);
    const replaceJson = (await replaceRes.json()) as { user: { profilePhotoUrl: string } };
    assert.notEqual(replaceJson.user.profilePhotoUrl, uploadJson1.user.profilePhotoUrl);

    const ownerGet2 = await fetch(`${baseUrl}${replaceJson.user.profilePhotoUrl}`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${ownerToken}` },
    });
    assert.equal(ownerGet2.status, 200);
    assert.equal(ownerGet2.headers.get('content-type'), 'image/webp');
    assert.notEqual(ownerGet2.headers.get('etag'), etag1);
    assert.equal(Buffer.compare(Buffer.from(await ownerGet2.arrayBuffer()), WEBP_SAMPLE_HEADER), 0);

    // 5. Delete avatar clears both DB blob and profilePhotoUrl
    const deleteRes = await fetch(`${baseUrl}/api/profile/me/photo`, {
      method: 'DELETE',
      headers: {
        Origin: 'http://localhost:5173',
        Cookie: `${SESSION_COOKIE_NAME}=${ownerToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
        'X-CSRF-Token': csrfToken,
      },
    });
    assert.equal(deleteRes.status, 200);
    const deleteJson = (await deleteRes.json()) as { user: { profilePhotoUrl: string | null } };
    assert.equal(deleteJson.user.profilePhotoUrl, null);
    assert.equal(store.avatars.has(OWNER_ID), false);

    const getAfterDelete = await fetch(`${baseUrl}/api/profile/avatars/${OWNER_ID}`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${ownerToken}` },
    });
    assert.equal(getAfterDelete.status, 404);
  });

  it('rejects spoofed invalid images and enforces the 1 MB maximum avatar size', async () => {
    assert.equal(MAX_FILE_SIZE_BYTES, 1 * 1024 * 1024);
    assert.equal(detectImageMimeFromBuffer(JPEG_SAMPLE_HEADER), 'image/jpeg');
    assert.equal(detectImageMimeFromBuffer(PNG_SAMPLE_HEADER), 'image/png');
    assert.equal(detectImageMimeFromBuffer(WEBP_SAMPLE_HEADER), 'image/webp');
    assert.equal(detectImageMimeFromBuffer(Buffer.from('not an image payload')), null);

    const now = new Date('2026-12-03T08:00:00.000Z');
    const store = createInMemoryAvatarDb([
      {
        id: OWNER_ID,
        full_name: 'Asha Owner',
        email: 'asha@example.com',
        password_hash: 'hash',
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
        token_version: 1,
        password_updated_at: null,
        created_at: now,
        updated_at: now,
      },
    ]);
    mock.method(pool, 'query', store.dbPool.query);
    mock.method(pool, 'connect', store.dbPool.connect);

    const ownerToken = signSessionCookie(OWNER_ID);
    const csrfToken = crypto.randomBytes(32).toString('hex');

    // Invalid magic bytes disguised as PNG
    const invalidForm = new FormData();
    invalidForm.append(
      'photo',
      new Blob([Buffer.from('MZ_FAKE_EXECUTABLE_CONTENT_HERE')], { type: 'image/png' }),
      'fake.png'
    );
    const invalidRes = await fetch(`${baseUrl}/api/profile/me/photo`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        Cookie: `${SESSION_COOKIE_NAME}=${ownerToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
        'X-CSRF-Token': csrfToken,
      },
      body: invalidForm,
    });
    assert.equal(invalidRes.status, 400);
    const invalidJson = (await invalidRes.json()) as { error: string };
    assert.match(invalidJson.error, /Invalid file content/i);

    // Oversized > 1 MB image (1 MB + 1 byte)
    const oversizedBuf = Buffer.alloc(MAX_FILE_SIZE_BYTES + 1, 0x00);
    PNG_SAMPLE_HEADER.copy(oversizedBuf, 0);
    const oversizedForm = new FormData();
    oversizedForm.append('photo', new Blob([oversizedBuf], { type: 'image/png' }), 'too-big.png');

    const oversizedRes = await fetch(`${baseUrl}/api/profile/me/photo`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        Cookie: `${SESSION_COOKIE_NAME}=${ownerToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
        'X-CSRF-Token': csrfToken,
      },
      body: oversizedForm,
    });
    assert.equal(oversizedRes.status, 400);
    const oversizedJson = (await oversizedRes.json()) as { error: string };
    assert.match(oversizedJson.error, /1 MB limit/i);

    const profilePagePath = path.resolve(__dirname, '../../client/src/pages/ProfilePage.tsx');
    const profilePageSource = fs.readFileSync(profilePagePath, 'utf8');
    assert.match(profilePageSource, /1 \* 1024 \* 1024/);
    assert.match(profilePageSource, /max 1 MB/);
  });

  it('backfills existing ~536 KB avatar idempotently without ever deleting original files', async () => {
    const existingAvatarFilename = 'avatar-sample-synthetic.png';
    const syntheticAvatarBuffer = Buffer.alloc(548915, 0);
    PNG_SAMPLE_HEADER.copy(syntheticAvatarBuffer, 0);
    assert(syntheticAvatarBuffer.length <= MAX_FILE_SIZE_BYTES, 'Sample avatar must fit within 1 MB limit');

    const now = new Date('2026-12-03T08:00:00.000Z');
    const MISSING_USER_ID = '44444444-4444-4444-8444-444444444444';
    const BAD_IMAGE_USER_ID = '55555555-5555-4555-8555-555555555555';

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abhaya-backfill-'));
    try {
      const copiedAvatar = path.join(tmpDir, existingAvatarFilename);
      fs.writeFileSync(copiedAvatar, syntheticAvatarBuffer);
      const invalidFile = path.join(tmpDir, 'bad-avatar.png');
      fs.writeFileSync(invalidFile, Buffer.from('not-a-valid-png-file-header'));

      const store = createInMemoryAvatarDb([
        {
          id: OWNER_ID,
          full_name: 'Legacy User',
          email: 'legacy@example.com',
          password_hash: 'hash',
          is_verified: true,
          email_verified_at: now,
          role: 'USER',
          phone_number: null,
          phone_verified: false,
          phone_verified_at: null,
          phone_sms_consent: false,
          phone_sms_consent_at: null,
          bio: null,
          profile_photo_url: `/uploads/avatars/${existingAvatarFilename}`,
          terms_accepted_at: now,
          token_version: 1,
          password_updated_at: null,
          created_at: now,
          updated_at: now,
        },
        {
          id: MISSING_USER_ID,
          full_name: 'Missing File User',
          email: 'missing@example.com',
          password_hash: 'hash',
          is_verified: true,
          email_verified_at: now,
          role: 'USER',
          phone_number: null,
          phone_verified: false,
          phone_verified_at: null,
          phone_sms_consent: false,
          phone_sms_consent_at: null,
          bio: null,
          profile_photo_url: '/uploads/avatars/does-not-exist.png',
          terms_accepted_at: now,
          token_version: 1,
          password_updated_at: null,
          created_at: now,
          updated_at: now,
        },
        {
          id: BAD_IMAGE_USER_ID,
          full_name: 'Invalid Image User',
          email: 'bad@example.com',
          password_hash: 'hash',
          is_verified: true,
          email_verified_at: now,
          role: 'USER',
          phone_number: null,
          phone_verified: false,
          phone_verified_at: null,
          phone_sms_consent: false,
          phone_sms_consent_at: null,
          bio: null,
          profile_photo_url: '/uploads/avatars/bad-avatar.png',
          terms_accepted_at: now,
          token_version: 1,
          password_updated_at: null,
          created_at: now,
          updated_at: now,
        },
      ]);

      // First run migrates the valid 536 KB PNG and skips missing/invalid without mutating their URLs
      const firstRun = await backfillExistingAvatars({
        dbPool: store.dbPool,
        avatarsDir: tmpDir,
      });
      assert.equal(firstRun.scanned, 3);
      assert.equal(firstRun.migrated, 1);
      assert.equal(firstRun.skippedMissingFile, 1);
      assert.equal(firstRun.skippedInvalidImage, 1);
      assert.equal(firstRun.failed, 0);

      const migratedAvatar = store.avatars.get(OWNER_ID);
      assert(migratedAvatar, 'Expected migrated 536 KB avatar in user_avatars');
      assert.equal(migratedAvatar.size_bytes, syntheticAvatarBuffer.length);
      assert.equal(migratedAvatar.mime_type, 'image/png');
      assert.match(
        store.users.get(OWNER_ID)?.profile_photo_url ?? '',
        new RegExp(`^/api/profile/avatars/${OWNER_ID}\\?v=\\d+$`)
      );

      // Invalid/missing URLs remain untouched
      assert.equal(store.users.get(MISSING_USER_ID)?.profile_photo_url, '/uploads/avatars/does-not-exist.png');
      assert.equal(store.users.get(BAD_IMAGE_USER_ID)?.profile_photo_url, '/uploads/avatars/bad-avatar.png');

      // Source files were NOT deleted
      assert.equal(fs.existsSync(copiedAvatar), true);
      assert.equal(fs.existsSync(invalidFile), true);
      assert.equal(fs.statSync(copiedAvatar).size, syntheticAvatarBuffer.length);

      // Second run is idempotent (migrated user is no longer in /uploads/avatars/%)
      const secondRun = await backfillExistingAvatars({
        dbPool: store.dbPool,
        avatarsDir: tmpDir,
      });
      assert.equal(secondRun.scanned, 2);
      assert.equal(secondRun.migrated, 0);
      assert.equal(store.avatars.get(OWNER_ID)?.size_bytes, syntheticAvatarBuffer.length);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detects Neon and sslmode=require URLs regardless of NODE_ENV, increases timeout, preserves local dev, and sanitizes errors', () => {
    const neonUrl = 'postgresql://neondb_owner:topsecretpass123@ep-cool-sky-123456.us-east-2.aws.neon.tech/abhayasakhi';
    assert.equal(isNeonOrSslRequiredUrl(neonUrl), true);
    assert.deepEqual(resolveDatabaseSslConfig(neonUrl, 'development'), { rejectUnauthorized: true });

    const sslRequireLocalUrl = 'postgresql://postgres:secretpw@localhost:5432/abhayasakhi?sslmode=require';
    assert.equal(isNeonOrSslRequiredUrl(sslRequireLocalUrl), true);
    assert.deepEqual(resolveDatabaseSslConfig(sslRequireLocalUrl, 'development'), { rejectUnauthorized: true });

    const localUrl = 'postgresql://postgres:localpass@localhost:5432/abhayasakhi';
    assert.equal(isNeonOrSslRequiredUrl(localUrl), false);
    assert.equal(resolveDatabaseSslConfig(localUrl, 'development'), false);
    assert.deepEqual(resolveDatabaseSslConfig(localUrl, 'production'), { rejectUnauthorized: true });

    const disabledUrl = 'postgresql://neondb_owner:secret@ep-demo.us-east-2.aws.neon.tech/db?sslmode=disable';
    assert.equal(resolveDatabaseSslConfig(disabledUrl, 'production'), false);

    const neonPoolConfig = buildPoolConfig({
      DATABASE_URL: neonUrl,
      NODE_ENV: 'development',
      DB_HOST: 'localhost',
      DB_PORT: 5432,
      DB_NAME: 'abhayasakhi',
      DB_USER: 'postgres',
      DB_PASSWORD: '',
    });
    assert.deepEqual(neonPoolConfig.ssl, { rejectUnauthorized: true });
    assert.equal(neonPoolConfig.connectionTimeoutMillis, NEON_COLD_START_TIMEOUT_MS);
    assert(neonPoolConfig.connectionTimeoutMillis! >= 12000);

    const localFieldConfig = buildPoolConfig({
      DATABASE_URL: undefined,
      NODE_ENV: 'development',
      DB_HOST: 'localhost',
      DB_PORT: 5432,
      DB_NAME: 'abhayasakhi',
      DB_USER: 'postgres',
      DB_PASSWORD: 'secret',
    });
    assert.equal(localFieldConfig.host, 'localhost');
    assert.equal(localFieldConfig.ssl, undefined);

    const leaked = new Error('Connection failed for postgresql://neondb_owner:MyRealPass!@ep-test.neon.tech/db password=xyz');
    const sanitized = sanitizeDbErrorMessage(leaked);
    assert.equal(sanitized.includes('MyRealPass!'), false);
    assert.equal(sanitized.includes('password=xyz'), false);
    assert.match(sanitized, /postgresql:\/\/\*\*\*:\*\*\*@/);
  });

  it('starts journey monitor even after transient startup DB failure, prevents duplicate timers, and handles sweep errors safely', async () => {
    let monitorStartCount = 0;

    // Startup helper must start monitor even when initial DB check fails or throws
    const failedProbe = await initializeDatabaseAndJourneyMonitor({
      probeDb: async () => ({
        ok: false,
        message: 'Neon compute waking up (timeout)',
        latencyMs: 12000,
      }),
      beginMonitor: () => {
        monitorStartCount += 1;
        return startJourneyMonitor({ intervalMs: 60_000 });
      },
    });
    assert.equal(failedProbe.ok, false);
    assert.equal(monitorStartCount, 1);
    assert.equal(isJourneyMonitorRunning(), true);

    // Duplicate start attempts do not register extra intervals
    assert.equal(startJourneyMonitor({ intervalMs: 60_000 }), false);
    stopJourneyMonitor();
    assert.equal(isJourneyMonitorRunning(), false);

    // Startup helper also catches thrown probe errors without blocking monitor startup
    const threwProbe = await initializeDatabaseAndJourneyMonitor({
      probeDb: async () => {
        throw new Error('ECONNRESET');
      },
      beginMonitor: () => startJourneyMonitor({ intervalMs: 60_000 }),
    });
    assert.equal(threwProbe.ok, false);
    assert.equal(isJourneyMonitorRunning(), true);
    stopJourneyMonitor();

    // Individual failing sweep catches errors cleanly without unhandled rejections
    const failedSweepResult = await executeSafeMonitorSweep(async () => {
      throw new Error('temporary database timeout on postgresql://user:secret@host/db');
    });
    assert.equal(failedSweepResult, false);

    const succeededSweepResult = await executeSafeMonitorSweep(async () => ({ warnedCount: 0, escalatedCount: 0 }));
    assert.equal(succeededSweepResult, true);
  });

  it('discovers migrations 001-015 in order across src and compiled dist without modifying server startup', () => {
    const migrationsDir = resolveMigrationsDir(path.resolve(__dirname, '../src/db'));
    const files = discoverMigrationFiles(migrationsDir);

    assert(files.length >= 17, `Expected at least 17 migrations, found ${files.length}`);
    assert.equal(files[0], '001_create_users_table.sql');
    assert(files.includes('014_email_provider_acceptance_states.sql'));
    assert(files.includes('015_persistent_avatar_storage.sql'));
    assert(files.includes('016_emergency_push_and_offline_recovery.sql'));
    assert.equal(files[files.length - 1], '017_live_sos_location_and_nearby_helpers.sql');

    const migration015Sql = fs.readFileSync(path.join(migrationsDir, '015_persistent_avatar_storage.sql'), 'utf8');
    assert.match(migration015Sql, /CREATE TABLE IF NOT EXISTS user_avatars/i);
    assert.match(migration015Sql, /BYTEA/i);
    assert.match(migration015Sql, /1048576/);
    assert.doesNotMatch(migration015Sql, /\b(UPDATE users|DELETE FROM users|TRUNCATE|DROP TABLE)\b/i);

    const serverSource = fs.readFileSync(path.resolve(__dirname, '../src/server.ts'), 'utf8');
    assert.doesNotMatch(serverSource, /migrate/i);
  });

  it('verifies Render hosting config, RENDER_EXTERNAL_URL fallback, and sanitized production errors without secrets', () => {
    const prevAppBase = env.APP_BASE_URL;
    const prevCors = env.CORS_ORIGIN;
    const prevRenderUrl = env.RENDER_EXTERNAL_URL;
    const prevNodeEnv = env.NODE_ENV;

    try {
      (env as any).APP_BASE_URL = undefined;
      (env as any).CORS_ORIGIN = 'http://localhost:5173';
      (env as any).RENDER_EXTERNAL_URL = 'https://abhayasakhi.onrender.com/';
      assert.equal(getAppBaseUrl(), 'https://abhayasakhi.onrender.com');

      (env as any).APP_BASE_URL = 'https://app.abhayasakhi.org/';
      assert.equal(getAppBaseUrl(), 'https://app.abhayasakhi.org');

      (env as any).NODE_ENV = 'production';
      let statusSent = 0;
      let payloadSent: Record<string, unknown> | null = null;
      const resMock = {
        status(code: number) {
          statusSent = code;
          return this;
        },
        json(body: Record<string, unknown>) {
          payloadSent = body;
          return this;
        },
      } as any;

      const consoleErrMock = mock.method(console, 'error', () => {});
      errorHandler(
        new Error('Connection failed for postgresql://neondb_owner:SuperSecret@ep-demo.neon.tech/abhayasakhi'),
        {} as any,
        resMock,
        (() => {}) as any
      );
      assert.equal(statusSent, 500);
      assert.equal(payloadSent?.['status'], 'error');
      assert.equal(
        payloadSent?.['error'],
        'An unexpected internal error occurred. Please try again later.'
      );
      assert.equal(payloadSent?.['stack'], undefined);
      const loggedArgs = JSON.stringify(consoleErrMock.mock.calls[0]?.arguments ?? []);
      assert.equal(loggedArgs.includes('SuperSecret'), false);
      assert.match(loggedArgs, /postgresql:\/\/\*\*\*:\*\*\*@/);
    } finally {
      (env as any).APP_BASE_URL = prevAppBase;
      (env as any).CORS_ORIGIN = prevCors;
      (env as any).RENDER_EXTERNAL_URL = prevRenderUrl;
      (env as any).NODE_ENV = prevNodeEnv;
    }

    const renderYaml = fs.readFileSync(path.resolve(__dirname, '../../render.yaml'), 'utf8');
    assert.match(renderYaml, /healthCheckPath:\s*\/api\/health/);
    assert.match(renderYaml, /buildCommand:\s*npm run build:render/);
    assert.match(renderYaml, /startCommand:\s*npm start/);
    assert.match(renderYaml, /EMAIL_PROVIDER[\s\S]*value:\s*brevo/);
    assert.match(renderYaml, /SMS_PROVIDER[\s\S]*value:\s*none/);
  });
});

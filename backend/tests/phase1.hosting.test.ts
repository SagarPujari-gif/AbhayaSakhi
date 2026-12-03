import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import {
  createOriginPolicy,
  isLocalhostOrigin,
  normalizeOrigin,
  resolveAllowedOrigins,
} from '../src/config/origins';
import { pool } from '../src/config/database';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/middlewares/csrf.middleware';
import { initializeSocketServer } from '../src/services/socket.service';

const require = createRequire(__filename);
const clientIo = require('../../client/node_modules/socket.io-client') as {
  io: (url: string, opts?: Record<string, unknown>) => {
    connected: boolean;
    on: (event: string, cb: (...args: any[]) => void) => void;
    close: () => void;
    disconnect: () => void;
  };
};

interface RunningServer {
  server: http.Server;
  baseUrl: string;
}

const startHttpServer = async (
  app: ReturnType<typeof createApp>,
  withSocketOrigin?: Parameters<typeof initializeSocketServer>[1]
): Promise<RunningServer & { closeAll: () => Promise<void> }> => {
  const server = http.createServer(app);
  const ioServer = withSocketOrigin
    ? initializeSocketServer(server, withSocketOrigin)
    : undefined;

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  assert(address && typeof address === 'object', 'Server must bind to an ephemeral port');

  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    closeAll: async () => {
      if (ioServer) {
        await new Promise<void>((resolve) => {
          ioServer.close(() => resolve());
        });
      } else {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }
    },
  };
};

const clientDistDir = path.resolve(__dirname, '../../client/dist');
const clientAssetsDir = path.join(clientDistDir, 'assets');
const builtIndexHtml = fs.readFileSync(path.join(clientDistDir, 'index.html'), 'utf8');

describe('Phase 1: Express Production Hosting & Security', () => {
  let prodInstance: Awaited<ReturnType<typeof startHttpServer>>;
  let devInstance: Awaited<ReturnType<typeof startHttpServer>>;

  before(async () => {
    const prodApp = createApp({
      nodeEnv: 'production',
      corsOrigin: 'https://abhayasakhi.onrender.com/, https://app.abhayasakhi.org , http://localhost:5173',
      appBaseUrl: 'https://abhayasakhi.onrender.com',
    });

    const devApp = createApp({
      nodeEnv: 'development',
      corsOrigin: 'http://localhost:5173',
      port: 5001,
    });

    prodInstance = await startHttpServer(prodApp, {
      nodeEnv: 'production',
      corsOrigin: 'https://abhayasakhi.onrender.com/, https://app.abhayasakhi.org , http://localhost:5173',
      appBaseUrl: 'https://abhayasakhi.onrender.com',
    });
    devInstance = await startHttpServer(devApp);
  });

  after(async () => {
    await prodInstance?.closeAll();
    await devInstance?.closeAll();
    await pool.end();
  });

  describe('Origin normalization & policy', () => {
    it('normalizes whitespace, case, and trailing slashes while rejecting wildcards', () => {
      assert.equal(
        normalizeOrigin('  HTTPS://AbhayaSakhi.OnRender.COM/// '),
        'https://abhayasakhi.onrender.com'
      );
      assert.equal(normalizeOrigin('https://example.com/some/path/'), 'https://example.com');
      assert.equal(normalizeOrigin('*'), null);
      assert.equal(normalizeOrigin('https://*.onrender.com'), null);
      assert.equal(normalizeOrigin('not-a-url'), null);
      assert.equal(normalizeOrigin('ftp://files.example.com'), null);
    });

    it('parses comma-separated CORS_ORIGIN and allows localhost only in development', () => {
      const prodOrigins = resolveAllowedOrigins({
        nodeEnv: 'production',
        corsOrigin: ' https://abhayasakhi.onrender.com/ , https://safety.example.com/// , http://localhost:5173 ',
        appBaseUrl: 'https://abhayasakhi.onrender.com',
      });

      assert.deepEqual(prodOrigins, [
        'https://abhayasakhi.onrender.com',
        'https://safety.example.com',
      ]);
      assert.equal(prodOrigins.some((origin) => isLocalhostOrigin(origin)), false);

      const devOrigins = resolveAllowedOrigins({
        nodeEnv: 'development',
        corsOrigin: 'http://localhost:5173/',
        port: 5001,
      });

      assert(devOrigins.includes('http://localhost:5173'));
      assert(devOrigins.includes('http://127.0.0.1:5173'));
      assert(devOrigins.includes('http://localhost:5001'));
    });

    it('enforces strict matching without wildcards', () => {
      const policy = createOriginPolicy({
        nodeEnv: 'production',
        corsOrigin: 'https://abhayasakhi.onrender.com, https://app.abhayasakhi.org/',
      });
      assert.equal(policy.isAllowed('https://abhayasakhi.onrender.com/'), true);
      assert.equal(policy.isAllowed('https://app.abhayasakhi.org'), true);
      assert.equal(policy.isAllowed('http://localhost:5173'), false);
      assert.equal(policy.isAllowed('https://evil.example.com'), false);
      assert.equal(policy.isAllowed('*'), false);
    });
  });

  describe('Frontend static serving & React SPA fallback', () => {
    it('a. GET / returns compiled index.html with no-cache headers', async () => {
      const res = await fetch(`${prodInstance.baseUrl}/`);
      const body = await res.text();

      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /text\/html/i);
      assert.match(res.headers.get('cache-control') ?? '', /no-cache/i);
      assert.equal(body, builtIndexHtml);
    });

    it('b & c. GET /dashboard, /safety-map, /journey-guardian, and /emergency-ack serve SPA fallback', async () => {
      for (const route of [
        '/dashboard',
        '/safety-map',
        '/journey-guardian',
        '/journey-live?token=sample',
        '/emergency-ack?token=sample',
      ]) {
        const res = await fetch(`${prodInstance.baseUrl}${route}`);
        const body = await res.text();
        assert.equal(res.status, 200, `Expected 200 for ${route}`);
        assert.match(res.headers.get('content-type') ?? '', /text\/html/i);
        assert.equal(body, builtIndexHtml);
      }
    });

    it('f. Serves hashed static JS/CSS assets with immutable caching and preserves /uploads', async () => {
      const files = fs.readdirSync(clientAssetsDir);
      const jsFile = files.find((f) => f.endsWith('.js'));
      const cssFile = files.find((f) => f.endsWith('.css'));

      assert(jsFile, 'Expected compiled JS bundle in client/dist/assets');
      assert(cssFile, 'Expected compiled CSS bundle in client/dist/assets');

      const jsRes = await fetch(`${prodInstance.baseUrl}/assets/${jsFile}`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type') ?? '', /(javascript|ecmascript)/i);
      assert.equal(jsRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      assert.equal(jsRes.headers.get('x-content-type-options'), 'nosniff');
      await jsRes.text();

      const cssRes = await fetch(`${prodInstance.baseUrl}/assets/${cssFile}`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get('content-type') ?? '', /text\/css/i);
      assert.equal(cssRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      await cssRes.text();

      // Missing /assets/* and missing /uploads/* must return 404 JSON, never HTML
      const missingAssetRes = await fetch(`${prodInstance.baseUrl}/assets/nonexistent-chunk.js`);
      assert.equal(missingAssetRes.status, 404);
      assert.match(missingAssetRes.headers.get('content-type') ?? '', /application\/json/i);

      const missingUploadRes = await fetch(`${prodInstance.baseUrl}/uploads/avatars/missing.png`);
      assert.equal(missingUploadRes.status, 404);
      assert.match(missingUploadRes.headers.get('content-type') ?? '', /application\/json/i);

      // Compiled backend/dist/app.js resolves the exact same client/dist path and serves it at runtime
      const compiledAppPath = path.resolve(__dirname, '../dist/app.js');
      assert(fs.existsSync(compiledAppPath), 'Compiled backend/dist/app.js must exist');
      assert.equal(
        path.resolve(path.dirname(compiledAppPath), '../../client/dist'),
        clientDistDir
      );

      const compiledModule = require('../dist/app.js') as { createApp: typeof createApp };
      const compiledApp = compiledModule.createApp({
        nodeEnv: 'production',
        corsOrigin: 'https://abhayasakhi.onrender.com',
      });
      const compiledSrv = await startHttpServer(compiledApp);
      try {
        const spaRes = await fetch(`${compiledSrv.baseUrl}/safety-map`);
        assert.equal(spaRes.status, 200);
        assert.equal(await spaRes.text(), builtIndexHtml);

        const api404Res = await fetch(`${compiledSrv.baseUrl}/api/compiled-missing`);
        assert.equal(api404Res.status, 404);
        assert.match(api404Res.headers.get('content-type') ?? '', /application\/json/i);
      } finally {
        await compiledSrv.closeAll();
      }
    });
  });

  describe('API routing & health endpoint', () => {
    it('d. GET /api/health returns database-backed JSON status', async () => {
      const res = await fetch(`${prodInstance.baseUrl}/api/health`);
      const json = (await res.json()) as {
        status: string;
        ready: boolean;
        database: string;
      };

      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /application\/json/i);
      assert.equal(json.status, 'ok');
      assert.equal(json.ready, true);
      assert.equal(json.database, 'connected');
    });

    it('e. Unknown /api routes return JSON 404 and never HTML fallback', async () => {
      for (const apiPath of ['/api/does-not-exist', '/api/unknown/nested', '/api']) {
        const res = await fetch(`${prodInstance.baseUrl}${apiPath}`);
        const contentType = res.headers.get('content-type') ?? '';
        const json = (await res.json()) as { status: string; error: string };

        assert.equal(res.status, 404, `Expected 404 for ${apiPath}`);
        assert.match(contentType, /application\/json/i);
        assert.equal(json.status, 'error');
        assert.equal(json.error, 'Route not found');
      }
    });
  });

  describe('g. Helmet Content Security Policy & security headers', () => {
    it('emits restrictive production CSP directives without unsafe wildcards', async () => {
      const res = await fetch(`${prodInstance.baseUrl}/`);
      const csp = res.headers.get('content-security-policy') ?? '';
      await res.text();

      assert(csp.length > 0, 'Content-Security-Policy header must be present');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
      assert.equal(
        res.headers.get('referrer-policy'),
        'strict-origin-when-cross-origin',
        'Referrer-Policy must send origin on cross-origin OSM tile requests without leaking URL paths/tokens'
      );

      const directives = new Map<string, string>();
      for (const rawDirective of csp.split(';')) {
        const trimmed = rawDirective.trim();
        if (!trimmed) continue;
        const spaceIdx = trimmed.indexOf(' ');
        if (spaceIdx === -1) {
          directives.set(trimmed, '');
        } else {
          directives.set(trimmed.slice(0, spaceIdx), trimmed.slice(spaceIdx + 1));
        }
      }

      const scriptSrc = directives.get('script-src') ?? '';
      assert.equal(scriptSrc, "'self'");

      const styleTokens = (directives.get('style-src') ?? '').split(/\s+/).filter(Boolean);
      assert(styleTokens.includes("'self'"));
      assert(styleTokens.includes("'unsafe-inline'"));
      assert(styleTokens.includes('https://fonts.googleapis.com'));
      assert(!styleTokens.includes('https:') && !styleTokens.includes('*'));

      const fontTokens = (directives.get('font-src') ?? '').split(/\s+/).filter(Boolean);
      assert(fontTokens.includes("'self'"));
      assert(fontTokens.includes('https://fonts.gstatic.com'));
      assert(fontTokens.includes('data:'));
      assert(!fontTokens.includes('https:') && !fontTokens.includes('*'));

      const imgSrc = directives.get('img-src') ?? '';
      assert(imgSrc.includes("'self'"));
      assert(imgSrc.includes('data:'));
      assert(imgSrc.includes('blob:'));
      assert(imgSrc.includes('https://tile.openstreetmap.org'));
      assert(imgSrc.includes('https://*.tile.openstreetmap.org'));
      assert(imgSrc.includes('https://*.tile.openstreetmap.fr'));

      const connectSrc = directives.get('connect-src') ?? '';
      assert(connectSrc.includes("'self'"));
      assert(connectSrc.includes('https://abhayasakhi.onrender.com'));
      assert(connectSrc.includes('wss://abhayasakhi.onrender.com'));
      assert(connectSrc.includes('wss://app.abhayasakhi.org'));
      assert(!connectSrc.includes(' * ') && !connectSrc.endsWith(' *'));
      assert(!connectSrc.includes('http://localhost'));

      assert(directives.has('upgrade-insecure-requests'));
    });

    it('keeps local HTTP development functional by omitting upgrade-insecure-requests outside production', async () => {
      const res = await fetch(`${devInstance.baseUrl}/`);
      const csp = res.headers.get('content-security-policy') ?? '';
      await res.text();

      assert(csp.includes("connect-src 'self'"), 'Dev CSP should preserve connect-src');
      assert(csp.includes('http://localhost:5173'));
      assert(csp.includes('ws://localhost:5173'));
      assert(!csp.includes('upgrade-insecure-requests'));
    });
  });

  describe('h. CORS enforcement on HTTP & CSRF', () => {
    it('reflects explicitly allowed origins and rejects unknown or production-localhost origins', async () => {
      // Allowed configured origin (even if normalized from trailing slash)
      const allowedRes = await fetch(`${prodInstance.baseUrl}/api/health`, {
        headers: { Origin: 'https://abhayasakhi.onrender.com' },
      });
      assert.equal(allowedRes.status, 200);
      assert.equal(
        allowedRes.headers.get('access-control-allow-origin'),
        'https://abhayasakhi.onrender.com'
      );
      assert.equal(allowedRes.headers.get('access-control-allow-credentials'), 'true');
      await allowedRes.json();

      // Second comma-separated origin allowed
      const secondAllowedRes = await fetch(`${prodInstance.baseUrl}/api/health`, {
        headers: { Origin: 'https://app.abhayasakhi.org' },
      });
      assert.equal(
        secondAllowedRes.headers.get('access-control-allow-origin'),
        'https://app.abhayasakhi.org'
      );
      await secondAllowedRes.json();

      // Evil cross-site origin rejected without wildcard
      const evilRes = await fetch(`${prodInstance.baseUrl}/api/health`, {
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(evilRes.headers.get('access-control-allow-origin'), null);
      await evilRes.json();

      // Localhost origin rejected in production mode even if supplied in CORS_ORIGIN
      const prodLocalhostRes = await fetch(`${prodInstance.baseUrl}/api/health`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      assert.equal(prodLocalhostRes.headers.get('access-control-allow-origin'), null);
      await prodLocalhostRes.json();

      // Localhost origin allowed in development mode
      const devLocalhostRes = await fetch(`${devInstance.baseUrl}/api/health`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      assert.equal(devLocalhostRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');
      await devLocalhostRes.json();

      // State-changing POST from disallowed origin blocked by CSRF middleware
      const csrfBlocked = await fetch(`${prodInstance.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({}),
      });
      assert.equal(csrfBlocked.status, 403);
      const blockedJson = (await csrfBlocked.json()) as { status: string; error: string };
      assert.equal(blockedJson.status, 'error');
    });
  });

  describe('i. Socket.IO same-origin handshake', () => {
    it('accepts configured origin handshake and rejects disallowed origin at Engine.IO gate', async () => {
      // Disallowed cross-site origin is blocked by Engine.IO allowRequest before middleware runs
      const disallowedError = await new Promise<Error>((resolve, reject) => {
        const socket = clientIo.io(prodInstance.baseUrl, {
          path: '/socket.io',
          transports: ['polling'],
          reconnection: false,
          extraHeaders: {
            Origin: 'https://evil.example',
          },
        });
        const timer = setTimeout(() => {
          socket.close();
          reject(new Error('Timed out waiting for disallowed origin rejection'));
        }, 4000);
        socket.on('connect', () => {
          clearTimeout(timer);
          socket.close();
          reject(new Error('Disallowed Socket.IO origin unexpectedly connected'));
        });
        socket.on('connect_error', (err: Error) => {
          clearTimeout(timer);
          socket.close();
          resolve(err);
        });
      });

      assert.notEqual(
        disallowedError.message,
        'Authentication required for real-time journey updates.'
      );

      // Configured same-origin passes Engine.IO CORS/allowRequest into Socket.IO JWT middleware
      const allowedOutcome = await new Promise<string>((resolve, reject) => {
        const socket = clientIo.io(prodInstance.baseUrl, {
          path: '/socket.io',
          transports: ['polling', 'websocket'],
          reconnection: false,
          extraHeaders: {
            Origin: 'https://abhayasakhi.onrender.com',
          },
        });
        const timer = setTimeout(() => {
          socket.close();
          reject(new Error('Timed out waiting for allowed origin Socket.IO handshake'));
        }, 4000);
        socket.on('connect', () => {
          clearTimeout(timer);
          socket.close();
          resolve('connected');
        });
        socket.on('connect_error', (err: Error) => {
          clearTimeout(timer);
          socket.close();
          resolve(err.message);
        });
      });

      assert.equal(allowedOutcome, 'Authentication required for real-time journey updates.');

      // If an active verified user exists in DB, verify complete authenticated websocket handshake
      const existingUser = await pool.query<{ id: string; token_version: number }>(
        `SELECT id, token_version FROM users WHERE is_verified = true LIMIT 1`
      );
      if (existingUser.rows.length > 0) {
        const userRow = existingUser.rows[0];
        const signedJwt = jwt.sign(
          { sub: userRow.id, tv: userRow.token_version },
          env.JWT_SECRET,
          { algorithm: 'HS256', expiresIn: '5m' }
        );

        await new Promise<void>((resolve, reject) => {
          const socket = clientIo.io(prodInstance.baseUrl, {
            path: '/socket.io',
            transports: ['websocket', 'polling'],
            reconnection: false,
            extraHeaders: {
              Origin: 'https://abhayasakhi.onrender.com',
              Cookie: `${SESSION_COOKIE_NAME}=${signedJwt}`,
            },
          });
          const timer = setTimeout(() => {
            socket.close();
            reject(new Error('Timed out waiting for authenticated Socket.IO connection'));
          }, 4000);
          socket.on('connect', () => {
            clearTimeout(timer);
            assert.equal(socket.connected, true);
            socket.disconnect();
            resolve();
          });
          socket.on('connect_error', (err: Error) => {
            clearTimeout(timer);
            socket.close();
            reject(err);
          });
        });
      }
    });
  });

  describe('j. Trust proxy & express-rate-limit behind Render proxy', () => {
    it('isolates rate-limit buckets per X-Forwarded-For client IP without proxy validation errors', async () => {
      assert.equal(prodInstance.server.listening, true);

      const clientIpA = '198.51.100.10';
      const clientIpB = '198.51.100.11';

      // Trigger all 10 allowed requests for client A (validation 400 keeps DB untouched)
      for (let i = 0; i < 10; i++) {
        const res = await fetch(`${prodInstance.baseUrl}/api/auth/reset-password`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://abhayasakhi.onrender.com',
            'X-Forwarded-For': clientIpA,
          },
          body: JSON.stringify({}),
        });
        assert.equal(res.status, 400);
        await res.json();
      }

      // 11th request from client A hits 429 rate limit
      const throttledRes = await fetch(`${prodInstance.baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://abhayasakhi.onrender.com',
          'X-Forwarded-For': clientIpA,
        },
        body: JSON.stringify({}),
      });
      assert.equal(throttledRes.status, 429);
      const throttledJson = (await throttledRes.json()) as { status: string; error: string };
      assert.equal(throttledJson.status, 'error');

      // Different client B behind the same proxy still has its own fresh rate-limit bucket
      const clientBRes = await fetch(`${prodInstance.baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://abhayasakhi.onrender.com',
          'X-Forwarded-For': clientIpB,
        },
        body: JSON.stringify({}),
      });
      assert.equal(clientBRes.status, 400);
      assert.equal(clientBRes.headers.get('ratelimit-remaining'), '9');
      await clientBRes.json();
    });
  });

  describe('Auth, login, and double-submit CSRF checks', () => {
    it('preserves CSRF issuance, protected route auth checks, and invalid-credential handling', async () => {
      // 1. CSRF endpoint sets readable cookie and returns matching token
      const csrfRes = await fetch(`${devInstance.baseUrl}/api/auth/csrf`);
      assert.equal(csrfRes.status, 200);
      const csrfJson = (await csrfRes.json()) as { status: string; csrfToken: string };
      assert.equal(csrfJson.status, 'ok');
      assert.match(csrfJson.csrfToken, /^[a-f0-9]{64}$/i);

      const setCookieHeader = csrfRes.headers.get('set-cookie') ?? '';
      assert(setCookieHeader.includes(`${CSRF_COOKIE_NAME}=${csrfJson.csrfToken}`));

      // 2. Unauthenticated GET /api/auth/me rejects with 401
      const meRes = await fetch(`${devInstance.baseUrl}/api/auth/me`);
      assert.equal(meRes.status, 401);
      await meRes.json();

      // 3. Session cookie present + missing X-CSRF-Token rejects with 403 CSRF_INVALID
      const missingCsrfRes = await fetch(`${devInstance.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:5173',
          Cookie: `${SESSION_COOKIE_NAME}=dummy.session.jwt; ${CSRF_COOKIE_NAME}=${csrfJson.csrfToken}`,
        },
        body: JSON.stringify({
          email: 'nonexistent-phase1-check@example.com',
          password: 'DummyPassword!123',
        }),
      });
      assert.equal(missingCsrfRes.status, 403);
      const missingCsrfJson = (await missingCsrfRes.json()) as { code: string };
      assert.equal(missingCsrfJson.code, 'CSRF_INVALID');

      // 4. Matching CSRF token + invalid login credentials returns 401 cleanly
      const invalidLoginRes = await fetch(`${devInstance.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:5173',
          Cookie: `${SESSION_COOKIE_NAME}=dummy.session.jwt; ${CSRF_COOKIE_NAME}=${csrfJson.csrfToken}`,
          'X-CSRF-Token': csrfJson.csrfToken,
        },
        body: JSON.stringify({
          email: 'nonexistent-phase1-check@example.com',
          password: 'DummyPassword!123',
        }),
      });
      assert.equal(invalidLoginRes.status, 401);
      const invalidLoginJson = (await invalidLoginRes.json()) as { error: string };
      assert.equal(invalidLoginJson.error, 'Invalid email or password');
    });
  });
});

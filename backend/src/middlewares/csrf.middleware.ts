import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { defaultOriginPolicy, OriginPolicy } from '../config/origins';

export const SESSION_COOKIE_NAME = 'abhayasakhi_session';
export const CSRF_COOKIE_NAME = 'abhayasakhi_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

/**
 * Safely parses the HTTP Cookie header without external dependencies.
 */
export const parseCookies = (cookieHeader?: string): Record<string, string> => {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) {
    return cookies;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }

  return cookies;
};

/**
 * Convert short duration strings (e.g. '7d', '24h', '30m') into milliseconds.
 */
export const parseDurationToMs = (duration: string): number => {
  const match = duration.trim().match(/^(\d+)([smhd])$/i);
  if (!match) {
    return 7 * 24 * 60 * 60 * 1000;
  }
  const amount = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return amount * (multipliers[unit] ?? 24 * 60 * 60 * 1000);
};

const isProduction = (): boolean => env.NODE_ENV === 'production';

/**
 * Set the HttpOnly, SameSite=Lax JWT session cookie.
 */
export const setSessionCookie = (res: Response, token: string): void => {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction(),
    path: '/',
    maxAge: parseDurationToMs(env.JWT_EXPIRES_IN),
  });
};

/**
 * Clear the HttpOnly session cookie immediately on logout or password reset.
 */
export const clearSessionCookie = (res: Response): void => {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction(),
    path: '/',
  });
};

/**
 * Ensure a double-submit CSRF cookie exists and return its value.
 */
export const ensureCsrfCookie = (req: Request, res: Response): string => {
  const cookies = parseCookies(req.headers.cookie);
  const existing = cookies[CSRF_COOKIE_NAME];
  if (existing && /^[a-f0-9]{64}$/i.test(existing)) {
    return existing;
  }

  const token = crypto.randomBytes(32).toString('hex');
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: false, // Readable by same-origin SPA to echo in X-CSRF-Token header
    sameSite: 'lax',
    secure: isProduction(),
    path: '/',
    maxAge: parseDurationToMs(env.JWT_EXPIRES_IN),
  });
  return token;
};

/**
 * Constant-time string comparison for CSRF tokens.
 */
const timingSafeStringEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
};

/**
 * Builds origin & double-submit CSRF verification middleware for state-changing API requests.
 */
export const createCsrfProtection = (
  originPolicy: OriginPolicy = defaultOriginPolicy
) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }

    // Validate Origin when supplied by a browser using the shared origin policy
    const origin = req.headers.origin;
    if (origin && !originPolicy.isAllowed(origin)) {
      res.status(403).json({
        status: 'error',
        error: 'Cross-site request origin is not permitted.',
      });
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const hasSessionCookie = Boolean(cookies[SESSION_COOKIE_NAME]);

    // Enforce double-submit CSRF token whenever an active cookie session exists
    if (hasSessionCookie) {
      const csrfCookie = cookies[CSRF_COOKIE_NAME];
      const headerRaw = req.headers[CSRF_HEADER_NAME];
      const csrfHeader = typeof headerRaw === 'string' ? headerRaw.trim() : '';

      if (!csrfCookie || !csrfHeader || !timingSafeStringEqual(csrfCookie, csrfHeader)) {
        res.status(403).json({
          status: 'error',
          error: 'Invalid or missing CSRF token. Please refresh the page and try again.',
          code: 'CSRF_INVALID',
        });
        return;
      }
    }

    next();
  };
};

/**
 * Default Origin & double-submit CSRF middleware using runtime environment origins.
 */
export const csrfProtection = createCsrfProtection(defaultOriginPolicy);

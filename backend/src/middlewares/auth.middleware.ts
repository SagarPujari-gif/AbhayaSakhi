import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { findUserById } from '../models/user.model';
import { parseCookies, SESSION_COOKIE_NAME, clearSessionCookie } from './csrf.middleware';

interface JwtPayload {
  sub: string; // user UUID
  tv?: number; // token_version for session revocation
  iat: number;
  exp: number;
}

/**
 * Extract JWT from HttpOnly session cookie first, with Bearer header fallback.
 */
export const extractAuthToken = (req: Request): { token: string | null; viaCookie: boolean } => {
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken && cookieToken.trim().length > 0) {
    return { token: cookieToken.trim(), viaCookie: true };
  }

  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) {
      return { token: bearer, viaCookie: false };
    }
  }

  return { token: null, viaCookie: false };
};

/**
 * requireAuth middleware
 *
 * Validates the HttpOnly session cookie (or Authorization: Bearer token).
 * Verifies HS256 JWT signature, account existence, email verification, and token_version.
 * On success, attaches req.userId (verified UUID).
 */
export const requireAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const { token, viaCookie } = extractAuthToken(req);

  if (!token) {
    res.status(401).json({
      status: 'error',
      error: 'Authentication required. Please sign in to continue.',
    });
    return;
  }

  let decoded: JwtPayload;
  try {
    decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'],
    }) as JwtPayload;
  } catch (err: any) {
    if (viaCookie) {
      clearSessionCookie(res);
    }
    if (err?.name === 'TokenExpiredError') {
      res.status(401).json({ status: 'error', error: 'Session expired. Please sign in again.' });
    } else {
      res.status(401).json({ status: 'error', error: 'Invalid or malformed session token.' });
    }
    return;
  }

  if (!decoded.sub || typeof decoded.tv !== 'number') {
    if (viaCookie) clearSessionCookie(res);
    res.status(401).json({ status: 'error', error: 'Invalid session token.' });
    return;
  }

  try {
    const user = await findUserById(decoded.sub);
    if (!user) {
      if (viaCookie) clearSessionCookie(res);
      res.status(401).json({ status: 'error', error: 'Account session is no longer valid.' });
      return;
    }

    if (!user.is_verified) {
      if (viaCookie) clearSessionCookie(res);
      res.status(403).json({ status: 'error', error: 'Verify your email first.' });
      return;
    }

    if (decoded.tv !== user.token_version) {
      if (viaCookie) clearSessionCookie(res);
      res.status(401).json({
        status: 'error',
        error: 'Session has expired or been signed out. Please sign in again.',
      });
      return;
    }

    (req as any).userId = user.id;
    next();
  } catch (err: any) {
    console.error('⚠️ [AuthMiddleware] Database lookup failure:', err?.message || 'ERR');
    res.status(503).json({
      status: 'error',
      code: 'DATABASE_UNAVAILABLE',
      error: 'Database service temporarily unavailable. Please try again in a moment.',
    });
  }
};

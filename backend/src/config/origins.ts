import type { CorsOptions } from 'cors';
import { env } from './env';

export interface OriginPolicyOptions {
  corsOrigin?: string;
  appBaseUrl?: string;
  renderExternalUrl?: string;
  nodeEnv?: string;
  port?: number;
}

export interface OriginPolicy {
  nodeEnv: string;
  isProduction: boolean;
  allowedOrigins: string[];
  allowedOriginSet: Set<string>;
  connectSrcOrigins: string[];
  isAllowed: (origin: string | undefined) => boolean;
  expressCorsOrigin: CorsOptions['origin'];
}

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Normalizes a single configured or incoming Origin header string.
 * Rejects empty values, wildcards, non-HTTP(S) schemes, and embedded credentials.
 */
export const normalizeOrigin = (raw: string): string | null => {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.includes('*')) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password || parsed.origin === 'null') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
};

/**
 * Returns true if the normalized origin refers to a loopback/localhost host.
 */
export const isLocalhostOrigin = (origin: string): boolean => {
  try {
    const parsed = new URL(origin);
    return LOCALHOST_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
};

/**
 * Parses a comma-separated origin list into deduplicated, normalized origins.
 */
export const parseCommaSeparatedOrigins = (rawList?: string): string[] => {
  if (!rawList) {
    return [];
  }

  const normalized: string[] = [];
  const seen = new Set<string>();

  for (const entry of rawList.split(',')) {
    const origin = normalizeOrigin(entry);
    if (origin && !seen.has(origin)) {
      seen.add(origin);
      normalized.push(origin);
    }
  }

  return normalized;
};

/**
 * Resolves the authoritative allowed origin list across Express CORS, CSRF checks, and Socket.IO.
 * - Parses comma-separated CORS_ORIGIN entries plus optional APP_BASE_URL / RENDER_EXTERNAL_URL.
 * - Allows localhost origins ONLY in development (never in production).
 */
export const resolveAllowedOrigins = (options?: OriginPolicyOptions): string[] => {
  const useEnvDefaults = options === undefined;
  const nodeEnv = options?.nodeEnv ?? env.NODE_ENV;
  const isProduction = nodeEnv === 'production';
  const port = options?.port ?? (useEnvDefaults ? env.PORT : undefined);

  const corsRaw = options?.corsOrigin ?? (useEnvDefaults ? env.CORS_ORIGIN : '');
  const appBaseRaw = options?.appBaseUrl ?? (useEnvDefaults ? env.APP_BASE_URL : undefined);
  const renderExternalRaw =
    options?.renderExternalUrl ?? (useEnvDefaults ? env.RENDER_EXTERNAL_URL : undefined);

  const candidates = [
    ...parseCommaSeparatedOrigins(corsRaw),
    ...parseCommaSeparatedOrigins(appBaseRaw),
    ...parseCommaSeparatedOrigins(renderExternalRaw),
  ];

  if (nodeEnv === 'development') {
    candidates.push('http://localhost:5173', 'http://127.0.0.1:5173');
    if (typeof port === 'number' && Number.isFinite(port) && port > 0) {
      candidates.push(`http://localhost:${port}`, `http://127.0.0.1:${port}`);
    }
  }

  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const rawCandidate of candidates) {
    const normalized = normalizeOrigin(rawCandidate);
    if (!normalized) continue;
    // Production strictly excludes localhost/loopback origins even if misconfigured
    if (isProduction && isLocalhostOrigin(normalized)) continue;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      resolved.push(normalized);
    }
  }

  return resolved;
};

/**
 * Derives explicit HTTP(S) and matching WS(S) origins for CSP connect-src without wildcards.
 */
const buildConnectSrcOrigins = (allowedOrigins: string[], nodeEnv: string): string[] => {
  const sources = new Set<string>();

  for (const origin of allowedOrigins) {
    sources.add(origin);
    if (origin.startsWith('https://')) {
      sources.add(`wss://${origin.slice('https://'.length)}`);
    } else if (origin.startsWith('http://')) {
      sources.add(`ws://${origin.slice('http://'.length)}`);
    }
  }

  if (nodeEnv === 'development') {
    sources.add('http://localhost:5173');
    sources.add('ws://localhost:5173');
    sources.add('http://127.0.0.1:5173');
    sources.add('ws://127.0.0.1:5173');
  }

  return Array.from(sources);
};

/**
 * Builds a unified origin validator shared by Express CORS, CSRF middleware, and Socket.IO.
 */
export const createOriginPolicy = (options?: OriginPolicyOptions): OriginPolicy => {
  const nodeEnv = options?.nodeEnv ?? env.NODE_ENV;
  const isProduction = nodeEnv === 'production';
  const allowedOrigins = resolveAllowedOrigins(options);
  const allowedOriginSet = new Set(allowedOrigins);
  const connectSrcOrigins = buildConnectSrcOrigins(allowedOrigins, nodeEnv);

  const isAllowed = (origin: string | undefined): boolean => {
    if (!origin) return false;
    const normalized = normalizeOrigin(origin);
    if (!normalized) return false;
    if (isProduction && isLocalhostOrigin(normalized)) return false;
    return allowedOriginSet.has(normalized);
  };

  const expressCorsOrigin: CorsOptions['origin'] = (requestOrigin, callback) => {
    // Allow non-browser or same-origin requests that do not send an Origin header
    if (!requestOrigin) {
      callback(null, true);
      return;
    }

    if (isAllowed(requestOrigin)) {
      callback(null, true);
      return;
    }

    // Reject disallowed CORS origins without emitting Access-Control-Allow-Origin: *
    callback(null, false);
  };

  return {
    nodeEnv,
    isProduction,
    allowedOrigins,
    allowedOriginSet,
    connectSrcOrigins,
    isAllowed,
    expressCorsOrigin,
  };
};

export const defaultOriginPolicy = createOriginPolicy();

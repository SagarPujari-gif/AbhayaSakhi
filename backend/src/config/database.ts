import { Pool, PoolConfig } from 'pg';
import { env, EnvConfig } from './env';

export const NEON_COLD_START_TIMEOUT_MS = 12000;
export const LOCAL_DB_TIMEOUT_MS = 5000;

const SSL_REQUIRED_MODES = new Set(['require', 'verify-ca', 'verify-full', 'prefer']);

/**
 * Redacts connection string userinfo and password parameters before logging.
 */
export const sanitizeDbErrorMessage = (error: unknown): string => {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'PostgreSQL error';

  return raw
    .replace(/postgres(?:ql)?:\/\/[^/\s@]+@/gi, (match) => {
      const scheme = match.split('://')[0];
      return `${scheme}://***:***@`;
    })
    .replace(/(password=)[^\s&;]+/gi, '$1***');
};

export const isNeonOrSslRequiredUrl = (databaseUrl?: string): boolean => {
  if (!databaseUrl || !databaseUrl.trim()) {
    return false;
  }

  try {
    const parsed = new URL(databaseUrl.trim());
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    if (sslMode === 'disable') {
      return false;
    }
    if (sslMode && SSL_REQUIRED_MODES.has(sslMode)) {
      return true;
    }
    const sslParam = parsed.searchParams.get('ssl')?.toLowerCase();
    if (sslParam === 'true' || sslParam === '1') {
      return true;
    }
    if (sslParam === 'false' || sslParam === '0') {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    return hostname === 'neon.tech' || hostname.endsWith('.neon.tech');
  } catch {
    const normalized = databaseUrl.toLowerCase();
    if (normalized.includes('sslmode=disable')) {
      return false;
    }
    return (
      normalized.includes('sslmode=require') ||
      normalized.includes('sslmode=verify-ca') ||
      normalized.includes('sslmode=verify-full') ||
      normalized.includes('.neon.tech')
    );
  }
};

export const resolveDatabaseSslConfig = (
  databaseUrl: string | undefined,
  nodeEnv: string
): PoolConfig['ssl'] => {
  if (databaseUrl && databaseUrl.trim()) {
    try {
      const parsed = new URL(databaseUrl.trim());
      const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
      if (sslMode === 'disable') {
        return false;
      }
    } catch {
      if (databaseUrl.toLowerCase().includes('sslmode=disable')) {
        return false;
      }
    }
  }

  if (isNeonOrSslRequiredUrl(databaseUrl) || nodeEnv === 'production') {
    return { rejectUnauthorized: true };
  }

  return false;
};

type DbEnvSubset = Pick<
  EnvConfig,
  'DATABASE_URL' | 'NODE_ENV' | 'DB_HOST' | 'DB_PORT' | 'DB_NAME' | 'DB_USER' | 'DB_PASSWORD'
>;

export const buildPoolConfig = (configEnv: DbEnvSubset = env): PoolConfig => {
  if (configEnv.DATABASE_URL && configEnv.DATABASE_URL.trim()) {
    return {
      connectionString: configEnv.DATABASE_URL,
      ssl: resolveDatabaseSslConfig(configEnv.DATABASE_URL, configEnv.NODE_ENV),
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: NEON_COLD_START_TIMEOUT_MS,
    };
  }

  return {
    host: configEnv.DB_HOST,
    port: configEnv.DB_PORT,
    database: configEnv.DB_NAME,
    user: configEnv.DB_USER,
    password: configEnv.DB_PASSWORD,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: LOCAL_DB_TIMEOUT_MS,
  };
};

const poolConfig: PoolConfig = buildPoolConfig(env);

export const pool = new Pool(poolConfig);

// Handle idle pool client errors gracefully without exposing connection credentials
pool.on('error', (err) => {
  console.error('⚠️ Unexpected error on idle PostgreSQL client pool:', sanitizeDbErrorMessage(err));
});

export interface DbConnectionTestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  timestamp?: string;
  database?: string;
}

/**
 * Executes an actual SQL query to test PostgreSQL connectivity.
 * Never returns simulated success or exposes DB credentials.
 */
export const testDbConnection = async (): Promise<DbConnectionTestResult> => {
  const startTime = Date.now();
  let client;

  try {
    client = await pool.connect();
    const result = await client.query('SELECT NOW() AS current_time, current_database() AS db_name;');
    const latencyMs = Date.now() - startTime;

    return {
      ok: true,
      message: 'PostgreSQL connection verified successfully',
      latencyMs,
      timestamp: result.rows[0]?.current_time?.toISOString?.() ?? new Date().toISOString(),
      database: result.rows[0]?.db_name ?? env.DB_NAME,
    };
  } catch (error: unknown) {
    const latencyMs = Date.now() - startTime;
    return {
      ok: false,
      message: sanitizeDbErrorMessage(error) || 'Failed to connect to PostgreSQL database',
      latencyMs,
    };
  } finally {
    if (client) {
      client.release();
    }
  }
};

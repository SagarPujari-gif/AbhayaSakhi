import { Pool, PoolConfig } from 'pg';
import { env } from './env';

const poolConfig: PoolConfig = env.DATABASE_URL
  ? {
      connectionString: env.DATABASE_URL,
      ssl: env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    }
  : {
      host: env.DB_HOST,
      port: env.DB_PORT,
      database: env.DB_NAME,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    };

export const pool = new Pool(poolConfig);

// Handle idle pool client errors gracefully
pool.on('error', (err) => {
  console.error('⚠️ Unexpected error on idle PostgreSQL client pool:', err.message);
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
 * Never returns simulated success.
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
  } catch (error: any) {
    const latencyMs = Date.now() - startTime;
    return {
      ok: false,
      message: error?.message || 'Failed to connect to PostgreSQL database',
      latencyMs,
    };
  } finally {
    if (client) {
      client.release();
    }
  }
};

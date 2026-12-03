/**
 * migrate.ts — Run all SQL migration files in order.
 * Usage (dev) : npm --prefix backend run migrate
 * Usage (prod): npm --prefix backend run migrate:prod
 *
 * Safety: Migrations use IF NOT EXISTS / transactions; running twice is safe.
 * Never auto-invoked during normal HTTP server startup.
 */
import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import { pool, sanitizeDbErrorMessage } from '../config/database';

/**
 * Resolve the migrations directory across both TypeScript source (src/db/migrations)
 * and compiled JS execution (dist/db/migrations or fallback to src/db/migrations).
 */
export const resolveMigrationsDir = (baseDir: string = __dirname): string => {
  const adjacentDir = path.join(baseDir, 'migrations');
  if (fs.existsSync(adjacentDir)) {
    return adjacentDir;
  }

  const srcFallbackDir = path.resolve(baseDir, '../../src/db/migrations');
  if (fs.existsSync(srcFallbackDir)) {
    return srcFallbackDir;
  }

  return adjacentDir;
};

export const discoverMigrationFiles = (migrationsDir: string = resolveMigrationsDir()): string[] => {
  if (!fs.existsSync(migrationsDir)) {
    return [];
  }

  return fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort(); // alphabetical = chronological by naming convention
};

export const runMigrations = async (options?: {
  dbPool?: Pick<Pool, 'query' | 'end'>;
  migrationsDir?: string;
  closePool?: boolean;
}): Promise<string[]> => {
  const dbPool = options?.dbPool ?? pool;
  const migrationsDir = options?.migrationsDir ?? resolveMigrationsDir();
  const files = discoverMigrationFiles(migrationsDir);

  if (files.length === 0) {
    console.log('No migration files found.');
    if (options?.closePool !== false) {
      await dbPool.end();
    }
    return [];
  }

  const applied: string[] = [];

  for (const file of files) {
    const filePath = path.join(migrationsDir, file);
    const sql = fs.readFileSync(filePath, 'utf-8');

    console.log(`⏳ Running migration: ${file}`);
    try {
      await dbPool.query(sql);
      applied.push(file);
      console.log(`✅ Migration applied: ${file}`);
    } catch (err: unknown) {
      console.error(`❌ Migration failed: ${file}`);
      console.error(sanitizeDbErrorMessage(err));
      throw err;
    }
  }

  if (options?.closePool !== false) {
    await dbPool.end();
  }
  console.log('\n🎉 All migrations completed successfully.');
  return applied;
};

if (require.main === module) {
  runMigrations()
    .then(() => {
      process.exit(0);
    })
    .catch(async () => {
      try {
        await pool.end();
      } catch {
        // ignore close failure
      }
      process.exit(1);
    });
}

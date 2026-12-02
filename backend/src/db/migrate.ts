/**
 * migrate.ts — Run all SQL migration files in order.
 * Usage: npx tsx src/db/migrate.ts
 *
 * Safety: Migrations use IF NOT EXISTS; running twice is safe.
 */
import fs from 'fs';
import path from 'path';
import { pool } from '../config/database';

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

const runMigrations = async () => {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort(); // alphabetical = chronological by naming convention

  if (files.length === 0) {
    console.log('No migration files found.');
    process.exit(0);
  }

  for (const file of files) {
    const filePath = path.join(MIGRATIONS_DIR, file);
    const sql = fs.readFileSync(filePath, 'utf-8');

    console.log(`⏳ Running migration: ${file}`);
    try {
      await pool.query(sql);
      console.log(`✅ Migration applied: ${file}`);
    } catch (err: any) {
      console.error(`❌ Migration failed: ${file}`);
      console.error(err.message);
      process.exit(1);
    }
  }

  await pool.end();
  console.log('\n🎉 All migrations completed successfully.');
};

runMigrations();

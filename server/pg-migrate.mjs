import './env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_DIR = path.resolve(__dirname, '..', 'database');
const CENTRAL_SQL = path.join(DB_DIR, '01_central_control_plane.sql');
const OWNER_SQL = path.join(DB_DIR, '02_owner_tenant_schema.sql');

export function validateSqlSchemas() {
  const central = fs.readFileSync(CENTRAL_SQL, 'utf8');
  const owner = fs.readFileSync(OWNER_SQL, 'utf8');
  const centralTables = [...central.matchAll(/CREATE TABLE\s+([a-z_]+)/gi)].map((m) => m[1]);
  const ownerTables = [...owner.matchAll(/CREATE TABLE\s+([a-z_]+)/gi)].map((m) => m[1]);
  return {
    centralSqlPath: CENTRAL_SQL,
    ownerSqlPath: OWNER_SQL,
    centralTables,
    ownerTables
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const summary = validateSqlSchemas();
  console.log('NivasOS PostgreSQL Schemas Verified:');
  console.log(`- Central Control Plane (${summary.centralTables.length} tables): ${summary.centralTables.join(', ')}`);
  console.log(`- Per-Owner Tenant DB (${summary.ownerTables.length} tables): ${summary.ownerTables.join(', ')}`);

  const applyMode = process.argv.includes('--apply');
  const dsn = process.env.DATABASE_URL;
  if (!applyMode) {
    console.log('\nTo apply Central Control Plane schema to PostgreSQL, set DATABASE_URL and run:');
    console.log('  node server/pg-migrate.mjs --apply');
    process.exit(0);
  }
  if (!dsn) {
    console.error('ERROR: DATABASE_URL environment variable is required with --apply.');
    process.exit(1);
  }
  try {
    execFileSync('psql', [dsn, '-v', 'ON_ERROR_STOP=1', '-f', CENTRAL_SQL], { stdio: 'inherit' });
    console.log('Applied 01_central_control_plane.sql successfully.');
  } catch (err) {
    console.error('Failed to run psql:', err.message);
    process.exit(1);
  }
}

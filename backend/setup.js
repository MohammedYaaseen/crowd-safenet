/**
 * SafeNet — Full Database Setup Script
 * Runs once to:
 *  1. Create the `safenet_db` database if it doesn't exist
 *  2. Enable PostGIS + uuid-ossp extensions
 *  3. Create all tables with proper indexes
 *  4. Seed the default admin user (admin@safenet.local / admin123)
 */

require('dotenv').config();
const { Client } = require('pg');
const bcrypt = require('bcrypt');

const DB_USER     = process.env.DB_USER     || 'postgres';
const DB_PASSWORD = process.env.DB_PASSWORD || 'postgres';
const DB_HOST     = process.env.DB_HOST     || 'localhost';
const DB_PORT     = parseInt(process.env.DB_PORT || '5432');
const DB_NAME     = process.env.DB_NAME     || 'safenet_db';

const log  = (msg) => console.log(`  ✓ ${msg}`);
const warn = (msg) => console.log(`  ⚠ ${msg}`);
const err  = (msg) => console.log(`  ✗ ${msg}`);

async function run() {
  console.log('\n╔══════════════════════════════════════╗');
  console.log('║   SafeNet — Database Setup Script    ║');
  console.log('╚══════════════════════════════════════╝\n');

  // ── STEP 1: Connect to postgres (default db) to create safenet_db ──────────
  console.log('Step 1 — Connecting to PostgreSQL...');
  const adminClient = new Client({
    user: DB_USER, password: DB_PASSWORD,
    host: DB_HOST, port: DB_PORT,
    database: 'postgres',
  });

  try {
    await adminClient.connect();
    log(`Connected to PostgreSQL as "${DB_USER}"`);
  } catch (e) {
    err(`Cannot connect to PostgreSQL: ${e.message}`);
    err('Make sure PostgreSQL is running and credentials in .env are correct.');
    process.exit(1);
  }

  // ── STEP 2: Create database if not exists ──────────────────────────────────
  console.log(`\nStep 2 — Creating database "${DB_NAME}"...`);
  const dbExists = await adminClient.query(
    `SELECT 1 FROM pg_database WHERE datname = $1`, [DB_NAME]
  );
  if (dbExists.rows.length > 0) {
    warn(`Database "${DB_NAME}" already exists — skipping creation`);
  } else {
    await adminClient.query(`CREATE DATABASE "${DB_NAME}"`);
    log(`Database "${DB_NAME}" created`);
  }
  await adminClient.end();

  // ── STEP 3: Connect to safenet_db ─────────────────────────────────────────
  console.log(`\nStep 3 — Connecting to "${DB_NAME}"...`);
  const db = new Client({
    user: DB_USER, password: DB_PASSWORD,
    host: DB_HOST, port: DB_PORT,
    database: DB_NAME,
  });
  await db.connect();
  log(`Connected to "${DB_NAME}"`);

  // ── STEP 4: Enable Extensions ─────────────────────────────────────────────
  console.log('\nStep 4 — Enabling PostgreSQL extensions...');
  try {
    await db.query(`CREATE EXTENSION IF NOT EXISTS postgis`);
    log('PostGIS extension enabled');
  } catch (e) {
    warn(`PostGIS not available: ${e.message}`);
    warn('Geospatial features will be limited. Install PostGIS for full functionality.');
  }

  try {
    await db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    log('uuid-ossp extension enabled');
  } catch (e) {
    // Try pgcrypto as a fallback for UUID generation
    await db.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
    log('pgcrypto extension enabled (UUID fallback)');
  }

  // ── STEP 5: Create Tables ──────────────────────────────────────────────────
  console.log('\nStep 5 — Creating tables...');

  // Check if PostGIS is available to decide schema variant
  let hasPostGIS = false;
  try {
    await db.query(`SELECT PostGIS_version()`);
    hasPostGIS = true;
    log('PostGIS detected — using full geospatial schema');
  } catch (_) {
    warn('PostGIS not detected — using fallback schema (lat/lng columns only)');
  }

  // Users table
  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name        VARCHAR(120)  NOT NULL,
      email       VARCHAR(255)  UNIQUE NOT NULL,
      phone       VARCHAR(20)   UNIQUE NOT NULL,
      password    TEXT          NOT NULL,
      role        VARCHAR(20)   NOT NULL CHECK (role IN ('victim','volunteer','admin')),
      created_at  TIMESTAMPTZ   DEFAULT NOW()
    )
  `);
  log('Table: users');

  // Volunteer profiles — with or without PostGIS
  if (hasPostGIS) {
    await db.query(`
      CREATE TABLE IF NOT EXISTS volunteer_profiles (
        id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id      UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id_card_url  TEXT,
        status       VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                     CHECK (status IN ('PENDING','APPROVED','REJECTED')),
        is_active    BOOLEAN NOT NULL DEFAULT FALSE,
        location     GEOGRAPHY(POINT, 4326),
        lat          DOUBLE PRECISION,
        lng          DOUBLE PRECISION,
        last_seen_at TIMESTAMPTZ,
        updated_at   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    // Spatial index
    await db.query(`
      CREATE INDEX IF NOT EXISTS idx_volunteer_location
        ON volunteer_profiles USING GIST(location)
    `).catch(() => warn('Spatial index skipped'));
  } else {
    await db.query(`
      CREATE TABLE IF NOT EXISTS volunteer_profiles (
        id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id      UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id_card_url  TEXT,
        status       VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                     CHECK (status IN ('PENDING','APPROVED','REJECTED')),
        is_active    BOOLEAN NOT NULL DEFAULT FALSE,
        lat          DOUBLE PRECISION,
        lng          DOUBLE PRECISION,
        last_seen_at TIMESTAMPTZ,
        updated_at   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
  }
  log('Table: volunteer_profiles');

  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_volunteer_status_active
      ON volunteer_profiles(status, is_active)
  `);

  // Incidents table
  if (hasPostGIS) {
    await db.query(`
      CREATE TABLE IF NOT EXISTS incidents (
        id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        victim_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status       VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
                     CHECK (status IN ('ACTIVE','RESOLVED','CANCELLED')),
        trigger_lat  DOUBLE PRECISION NOT NULL,
        trigger_lng  DOUBLE PRECISION NOT NULL,
        notes        TEXT,
        created_at   TIMESTAMPTZ DEFAULT NOW(),
        resolved_at  TIMESTAMPTZ
      )
    `);
  } else {
    await db.query(`
      CREATE TABLE IF NOT EXISTS incidents (
        id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        victim_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status       VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
                     CHECK (status IN ('ACTIVE','RESOLVED','CANCELLED')),
        trigger_lat  DOUBLE PRECISION NOT NULL,
        trigger_lng  DOUBLE PRECISION NOT NULL,
        notes        TEXT,
        created_at   TIMESTAMPTZ DEFAULT NOW(),
        resolved_at  TIMESTAMPTZ
      )
    `);
  }
  log('Table: incidents');

  await db.query(`CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status)`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_incidents_victim  ON incidents(victim_id)`);

  // Incident volunteers join table
  await db.query(`
    CREATE TABLE IF NOT EXISTS incident_volunteers (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      incident_id  UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      volunteer_id UUID NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
      status       VARCHAR(20) NOT NULL DEFAULT 'NOTIFIED'
                   CHECK (status IN ('NOTIFIED','ACCEPTED','ARRIVED','DECLINED')),
      notified_at  TIMESTAMPTZ DEFAULT NOW(),
      accepted_at  TIMESTAMPTZ,
      UNIQUE(incident_id, volunteer_id)
    )
  `);
  log('Table: incident_volunteers');

  // Audio chunks
  await db.query(`
    CREATE TABLE IF NOT EXISTS audio_chunks (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      file_path   TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      created_at  TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_audio_incident ON audio_chunks(incident_id)`);
  log('Table: audio_chunks');

  // ── STEP 6: Seed Admin User ────────────────────────────────────────────────
  console.log('\nStep 6 — Seeding admin user...');
  const existing = await db.query(
    `SELECT id FROM users WHERE email = 'admin@safenet.local'`
  );

  if (existing.rows.length > 0) {
    // Update the password to make sure it's a valid hash
    const hash = await bcrypt.hash('admin123', 10);
    await db.query(
      `UPDATE users SET password = $1 WHERE email = 'admin@safenet.local'`,
      [hash]
    );
    log('Admin user updated with fresh password hash');
  } else {
    const hash = await bcrypt.hash('admin123', 10);
    await db.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ($1, $2, $3, $4, $5)`,
      ['System Admin', 'admin@safenet.local', '0000000000', hash, 'admin']
    );
    log('Admin user created');
  }

  // ── STEP 7: Verify everything ──────────────────────────────────────────────
  console.log('\nStep 7 — Verifying setup...');
  const tables = await db.query(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);
  log(`Tables in database: ${tables.rows.map(r => r.table_name).join(', ')}`);

  const adminUser = await db.query(`SELECT id, name, email, role FROM users WHERE role = 'admin'`);
  log(`Admin user: ${adminUser.rows[0].email} (${adminUser.rows[0].role})`);

  await db.end();

  // ── DONE ───────────────────────────────────────────────────────────────────
  console.log('\n╔══════════════════════════════════════════════════╗');
  console.log('║           ✅  Setup Complete!                    ║');
  console.log('╠══════════════════════════════════════════════════╣');
  console.log('║  Admin Login:                                    ║');
  console.log('║  Email    → admin@safenet.local                  ║');
  console.log('║  Password → admin123                             ║');
  console.log('╠══════════════════════════════════════════════════╣');
  console.log('║  Run: npm run dev                                ║');
  console.log('║  Open: http://localhost:5000                     ║');
  console.log('╚══════════════════════════════════════════════════╝\n');
}

run().catch((e) => {
  console.error('\n[SETUP FAILED]', e.message);
  console.error(e.stack);
  process.exit(1);
});

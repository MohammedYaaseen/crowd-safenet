-- ============================================================
-- SafeNet Database Schema
-- Run this file once against your PostgreSQL database:
--   psql -U postgres -d safenet_db -f schema.sql
-- ============================================================

-- Enable PostGIS extension for geospatial queries
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================
-- USERS TABLE (victims, volunteers, admins)
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name        VARCHAR(120)  NOT NULL,
  email       VARCHAR(255)  UNIQUE NOT NULL,
  phone       VARCHAR(20)   UNIQUE NOT NULL,
  password    TEXT          NOT NULL,
  role        VARCHAR(20)   NOT NULL CHECK (role IN ('victim','volunteer','admin')),
  created_at  TIMESTAMPTZ   DEFAULT NOW()
);

-- ============================================================
-- VOLUNTEER PROFILES TABLE
-- ============================================================
CREATE TABLE IF NOT EXISTS volunteer_profiles (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id_card_url     TEXT,           -- path to uploaded ID card image
  status          VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                  CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  is_active       BOOLEAN NOT NULL DEFAULT FALSE,  -- volunteer online/offline toggle
  location        GEOGRAPHY(POINT, 4326),          -- PostGIS point (lng, lat)
  last_seen_at    TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Spatial index for fast radial queries
CREATE INDEX IF NOT EXISTS idx_volunteer_location
  ON volunteer_profiles USING GIST(location);

-- Index for filtering active + approved volunteers quickly
CREATE INDEX IF NOT EXISTS idx_volunteer_status_active
  ON volunteer_profiles(status, is_active);

-- ============================================================
-- INCIDENTS TABLE
-- ============================================================
CREATE TABLE IF NOT EXISTS incidents (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  victim_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status          VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
                  CHECK (status IN ('ACTIVE','PENDING_VERIFICATION','RESOLVED','CANCELLED')),
  trigger_lat     DOUBLE PRECISION NOT NULL,
  trigger_lng     DOUBLE PRECISION NOT NULL,
  trigger_location GEOGRAPHY(POINT, 4326) GENERATED ALWAYS AS (
                    ST_SetSRID(ST_MakePoint(trigger_lng, trigger_lat), 4326)::GEOGRAPHY
                  ) STORED,
  resolution_video_url    TEXT,
  resolution_requested_at TIMESTAMPTZ,
  search_radius_meters    INTEGER DEFAULT 2000,
  notes           TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  resolved_at     TIMESTAMPTZ
);

-- Index on status for fast active incident lookups
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
CREATE INDEX IF NOT EXISTS idx_incidents_victim  ON incidents(victim_id);
CREATE INDEX IF NOT EXISTS idx_incidents_location ON incidents USING GIST(trigger_location);

-- ============================================================
-- INCIDENT VOLUNTEERS (many-to-many join)
-- ============================================================
CREATE TABLE IF NOT EXISTS incident_volunteers (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  incident_id   UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  volunteer_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status        VARCHAR(20) NOT NULL DEFAULT 'NOTIFIED'
                CHECK (status IN ('NOTIFIED','ACCEPTED','ARRIVED','DECLINED')),
  notified_at   TIMESTAMPTZ DEFAULT NOW(),
  accepted_at   TIMESTAMPTZ,
  UNIQUE(incident_id, volunteer_id)
);

-- ============================================================
-- AUDIO CHUNKS TABLE
-- ============================================================
CREATE TABLE IF NOT EXISTS audio_chunks (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  incident_id   UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  file_path     TEXT NOT NULL,    -- relative path under uploads/audio/
  chunk_index   INTEGER NOT NULL,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audio_incident ON audio_chunks(incident_id);

-- ============================================================
-- DEFAULT ADMIN USER
-- Password: admin123  (bcrypt hash — change immediately in production!)
-- Generate fresh hash: node -e "const b=require('bcrypt');b.hash('admin123',10).then(console.log)"
-- ============================================================
INSERT INTO users (name, email, phone, password, role)
VALUES (
  'System Admin',
  'admin@safenet.local',
  '0000000000',
  '$2b$10$PLACEHOLDER_HASH_REPLACE_ME',
  'admin'
) ON CONFLICT (email) DO NOTHING;

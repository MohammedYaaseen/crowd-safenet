const pool = require('./db');

/**
 * Idempotent schema migrations executed on server startup so cloud deployments
 * automatically gain new columns/constraints without manual SQL edits.
 */
async function ensureSchema() {
  try {
    await pool.query(`
      ALTER TABLE incidents
        ADD COLUMN IF NOT EXISTS resolution_video_url TEXT,
        ADD COLUMN IF NOT EXISTS resolution_requested_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS search_radius_meters INTEGER DEFAULT 2000;
    `);

    // Update status CHECK constraint to include PENDING_VERIFICATION
    await pool.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conrelid = 'incidents'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%status%'
            AND pg_get_constraintdef(oid) NOT LIKE '%PENDING_VERIFICATION%'
        ) THEN
          EXECUTE (
            SELECT 'ALTER TABLE incidents DROP CONSTRAINT ' || quote_ident(conname)
            FROM pg_constraint
            WHERE conrelid = 'incidents'::regclass
              AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%status%'
            LIMIT 1
          );
          ALTER TABLE incidents
            ADD CONSTRAINT incidents_status_check
            CHECK (status IN ('ACTIVE','PENDING_VERIFICATION','RESOLVED','CANCELLED'));
        END IF;
      END $$;
    `);

    console.log('[DB] Schema verified (video verification ready)');
  } catch (err) {
    console.error('[DB] Schema migration warning:', err.message);
  }
}

module.exports = { ensureSchema };

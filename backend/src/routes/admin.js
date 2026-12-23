const express = require('express');
const router  = express.Router();
const pool    = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');

// All admin routes require authentication + admin role
router.use(authenticate, requireRole('admin'));

// ---- GET /api/admin/volunteers/pending ----
router.get('/volunteers/pending', async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.phone, u.created_at,
              vp.id AS profile_id, vp.id_card_url, vp.status, vp.updated_at
       FROM volunteer_profiles vp
       JOIN users u ON u.id = vp.user_id
       WHERE vp.status = 'PENDING'
       ORDER BY vp.updated_at ASC`
    );
    return res.json(result.rows);
  } catch (err) {
    console.error('[Admin Pending]', err);
    return res.status(500).json({ error: 'Failed to fetch pending volunteers' });
  }
});

// ---- POST /api/admin/volunteers/:id/approve ----
router.post('/volunteers/:id/approve', async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE volunteer_profiles SET status = 'APPROVED', updated_at = NOW()
       WHERE user_id = $1 RETURNING user_id`,
      [req.params.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Volunteer not found' });
    return res.json({ message: 'Volunteer approved', userId: req.params.id });
  } catch (err) {
    console.error('[Admin Approve]', err);
    return res.status(500).json({ error: 'Failed to approve volunteer' });
  }
});

// ---- POST /api/admin/volunteers/:id/reject ----
router.post('/volunteers/:id/reject', async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE volunteer_profiles SET status = 'REJECTED', updated_at = NOW()
       WHERE user_id = $1 RETURNING user_id`,
      [req.params.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Volunteer not found' });
    return res.json({ message: 'Volunteer rejected', userId: req.params.id });
  } catch (err) {
    console.error('[Admin Reject]', err);
    return res.status(500).json({ error: 'Failed to reject volunteer' });
  }
});

// ---- GET /api/admin/incidents ----
router.get('/incidents', async (req, res) => {
  const { status } = req.query; // ?status=ACTIVE or ?status=ACTIVE,PENDING_VERIFICATION
  try {
    const params = [];
    let where = '';
    if (status) {
      const statuses = status.split(',').map(s => s.trim()).filter(Boolean);
      if (statuses.length === 1) {
        params.push(statuses[0]);
        where = `WHERE i.status = $1`;
      } else if (statuses.length > 1) {
        params.push(statuses);
        where = `WHERE i.status = ANY($1::text[])`;
      }
    }

    const result = await pool.query(
      `SELECT i.id, i.status, i.trigger_lat, i.trigger_lng,
              i.resolution_video_url, i.resolution_requested_at,
              i.search_radius_meters,
              i.created_at, i.resolved_at,
              u.name AS victim_name, u.phone AS victim_phone,
              COUNT(iv.id) AS volunteer_count
       FROM incidents i
       JOIN users u ON u.id = i.victim_id
       LEFT JOIN incident_volunteers iv ON iv.incident_id = i.id
       ${where}
       GROUP BY i.id, u.name, u.phone
       ORDER BY i.created_at DESC`,
      params
    );
    return res.json(result.rows);
  } catch (err) {
    console.error('[Admin Incidents]', err);
    return res.status(500).json({ error: 'Failed to fetch incidents' });
  }
});

// ---- GET /api/admin/stats ----
router.get('/stats', async (_req, res) => {
  try {
    const [incidents, volunteers, activeVol, resolved] = await Promise.all([
      pool.query(`SELECT COUNT(*) FROM incidents`),
      pool.query(`SELECT COUNT(*) FROM volunteer_profiles WHERE status = 'APPROVED'`),
      pool.query(`SELECT COUNT(*) FROM volunteer_profiles WHERE status = 'APPROVED' AND is_active = TRUE`),
      pool.query(`SELECT COUNT(*) FROM incidents WHERE status = 'RESOLVED'`),
    ]);

    return res.json({
      totalIncidents:       parseInt(incidents.rows[0].count),
      approvedVolunteers:   parseInt(volunteers.rows[0].count),
      activeVolunteers:     parseInt(activeVol.rows[0].count),
      resolvedIncidents:    parseInt(resolved.rows[0].count),
    });
  } catch (err) {
    console.error('[Admin Stats]', err);
    return res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// ---- GET /api/admin/volunteers/all ----
router.get('/volunteers/all', async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.phone, u.created_at,
              vp.status, vp.is_active, vp.id_card_url, vp.last_seen_at,
              ST_AsText(vp.location) AS loc_wkt
       FROM volunteer_profiles vp
       JOIN users u ON u.id = vp.user_id
       ORDER BY u.created_at DESC`
    );
    return res.json(result.rows);
  } catch (err) {
    console.error('[Admin All Volunteers]', err);
    return res.status(500).json({ error: 'Failed to fetch volunteers' });
  }
});

module.exports = router;

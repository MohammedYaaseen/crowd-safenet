const express = require('express');
const router  = express.Router();
const pool    = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');

// ---- POST /api/incident/trigger ----
// Victim triggers an emergency alert
router.post('/trigger', authenticate, requireRole('victim'), async (req, res) => {
  const { lat, lng } = req.body;
  if (lat == null || lng == null) {
    return res.status(400).json({ error: 'lat and lng are required' });
  }

  try {
    // Create incident record
    const incidentResult = await pool.query(
      `INSERT INTO incidents (victim_id, trigger_lat, trigger_lng)
       VALUES ($1, $2, $3)
       RETURNING id, victim_id, status, trigger_lat, trigger_lng, created_at`,
      [req.user.id, lat, lng]
    );
    const victimResult = await pool.query(
      `SELECT name, phone FROM users WHERE id = $1`,
      [req.user.id]
    );
    const incident = {
      ...incidentResult.rows[0],
      victim_name: victimResult.rows[0]?.name || 'Unknown Victim',
      victim_phone: victimResult.rows[0]?.phone || null,
    };

    // Find nearby APPROVED + ACTIVE volunteers within 2 km using PostGIS
    const volunteersResult = await pool.query(
      `SELECT u.id, u.name, u.phone,
              ST_Distance(
                vp.location,
                ST_SetSRID(ST_MakePoint($1, $2), 4326)::GEOGRAPHY
              ) AS distance_meters
       FROM volunteer_profiles vp
       JOIN users u ON u.id = vp.user_id
       WHERE vp.status = 'APPROVED'
         AND vp.is_active = TRUE
         AND ST_DWithin(
               vp.location,
               ST_SetSRID(ST_MakePoint($1, $2), 4326)::GEOGRAPHY,
               2000
             )
       ORDER BY distance_meters ASC`,
      [lng, lat]
    );

    const nearbyVolunteers = volunteersResult.rows;

    // Insert notified volunteers into join table
    for (const v of nearbyVolunteers) {
      await pool.query(
        `INSERT INTO incident_volunteers (incident_id, volunteer_id)
         VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [incident.id, v.id]
      );
    }

    // Fire socket event — handled by socketManager listening to this module's emitter
    if (req.app.get('io')) {
      const io = req.app.get('io');
      // Notify police dashboard
      io.to('dashboard').emit('dashboard:new_incident', {
        incident,
        nearbyVolunteers,
      });
      // Notify each nearby volunteer
      for (const v of nearbyVolunteers) {
        io.to(`volunteer:${v.id}`).emit('alert:new', {
          incidentId: incident.id,
          victimLat: lat,
          victimLng: lng,
          timestamp: incident.created_at,
        });
      }
    }

    return res.status(201).json({
      incident,
      notifiedVolunteers: nearbyVolunteers.length,
      volunteers: nearbyVolunteers,
    });
  } catch (err) {
    console.error('[Incident Trigger]', err);
    return res.status(500).json({ error: 'Failed to trigger incident' });
  }
});

// ---- GET /api/incident/:id ----
// Get full incident details (admin/police only)
router.get('/:id', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT i.*, u.name AS victim_name, u.phone AS victim_phone
       FROM incidents i
       JOIN users u ON u.id = i.victim_id
       WHERE i.id = $1`,
      [req.params.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Incident not found' });

    const volunteers = await pool.query(
      `SELECT iv.status, iv.notified_at, iv.accepted_at,
              u.name, u.phone
       FROM incident_volunteers iv
       JOIN users u ON u.id = iv.volunteer_id
       WHERE iv.incident_id = $1`,
      [req.params.id]
    );

    return res.json({ incident: result.rows[0], volunteers: volunteers.rows });
  } catch (err) {
    console.error('[Incident Get]', err);
    return res.status(500).json({ error: 'Failed to fetch incident' });
  }
});

// ---- POST /api/incident/:id/resolve ----
// Close/resolve an incident (victim or admin)
router.post('/:id/resolve', authenticate, requireRole('victim', 'admin'), async (req, res) => {
  try {
    const query = req.user.role === 'admin'
      ? `UPDATE incidents SET status = 'RESOLVED', resolved_at = NOW()
         WHERE id = $1 AND status = 'ACTIVE'
         RETURNING id`
      : `UPDATE incidents SET status = 'RESOLVED', resolved_at = NOW()
         WHERE id = $1 AND victim_id = $2 AND status = 'ACTIVE'
         RETURNING id`;
    const params = req.user.role === 'admin'
      ? [req.params.id]
      : [req.params.id, req.user.id];

    const result = await pool.query(query, params);
    if (!result.rows.length) {
      return res.status(404).json({ error: 'Active incident not found' });
    }

    if (req.app.get('io')) {
      req.app.get('io').emit('alert:resolved', { incidentId: req.params.id });
    }

    return res.json({ message: 'Incident resolved', id: req.params.id });
  } catch (err) {
    console.error('[Incident Resolve]', err);
    return res.status(500).json({ error: 'Failed to resolve incident' });
  }
});

module.exports = router;

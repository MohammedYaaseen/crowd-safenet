const express = require('express');
const router  = express.Router();
const pool    = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { uploadResolutionVideo } = require('../middleware/upload');
const { persistUploadedFile } = require('../config/storage');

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

    // Dynamic Radius Expansion: try 2 km -> 5 km -> 10 km using PostGIS (GiST R-Tree + WGS 84 geodesic)
    // Stops at the smallest radius that yields at least one approved & active volunteer.
    const SEARCH_RADII_METERS = [2000, 5000, 10000];
    let nearbyVolunteers = [];
    let usedRadiusMeters = SEARCH_RADII_METERS[0];

    for (const radiusMeters of SEARCH_RADII_METERS) {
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
                 $3
               )
         ORDER BY distance_meters ASC`,
        [lng, lat, radiusMeters]
      );
      usedRadiusMeters = radiusMeters;
      if (volunteersResult.rows.length > 0) {
        nearbyVolunteers = volunteersResult.rows;
        break;
      }
    }

    // Persist the effective radius used for this incident
    await pool.query(
      `UPDATE incidents SET search_radius_meters = $1 WHERE id = $2`,
      [usedRadiusMeters, incident.id]
    );
    incident.search_radius_meters = usedRadiusMeters;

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
        searchRadiusMeters: usedRadiusMeters,
      });
      // Notify each nearby volunteer
      for (const v of nearbyVolunteers) {
        io.to(`volunteer:${v.id}`).emit('alert:new', {
          incidentId: incident.id,
          victimLat: lat,
          victimLng: lng,
          distanceMeters: Math.round(v.distance_meters),
          searchRadiusMeters: usedRadiusMeters,
          timestamp: incident.created_at,
        });
      }
    }

    return res.status(201).json({
      incident,
      searchRadiusMeters: usedRadiusMeters,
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

// ---- POST /api/incident/:id/request-resolve ----
// Victim submits a short safety confirmation video to request closing the SOS.
// The incident stays active (PENDING_VERIFICATION) until an admin verifies the video.
router.post('/:id/request-resolve', authenticate, requireRole('victim'), (req, res) => {
  uploadResolutionVideo(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'A safety confirmation video is required' });

    try {
      const { storedValue, publicUrl, storage } = await persistUploadedFile(req.file, 'resolution_videos');

      const result = await pool.query(
        `UPDATE incidents
         SET status = 'PENDING_VERIFICATION',
             resolution_video_url = $1,
             resolution_requested_at = NOW()
         WHERE id = $2 AND victim_id = $3 AND status IN ('ACTIVE', 'PENDING_VERIFICATION')
         RETURNING id, victim_id, status, resolution_video_url, resolution_requested_at, trigger_lat, trigger_lng`,
        [storedValue, req.params.id, req.user.id]
      );

      if (!result.rows.length) {
        return res.status(404).json({ error: 'Active incident not found for this account' });
      }

      const incident = result.rows[0];
      const victimRes = await pool.query(`SELECT name, phone FROM users WHERE id = $1`, [req.user.id]);
      incident.victim_name = victimRes.rows[0]?.name || 'Unknown Victim';
      incident.victim_phone = victimRes.rows[0]?.phone || null;

      if (req.app.get('io')) {
        req.app.get('io').to('dashboard').emit('dashboard:resolution_requested', {
          incidentId: incident.id,
          incident,
          videoUrl: publicUrl,
          requestedAt: incident.resolution_requested_at,
        });
      }

      return res.json({
        message: 'Safety video submitted. Waiting for Command Center verification.',
        incident,
        storage,
      });
    } catch (dbErr) {
      console.error('[Incident Request Resolve]', dbErr);
      return res.status(500).json({ error: 'Failed to submit safety verification video' });
    }
  });
});

// ---- POST /api/incident/:id/reject-resolve ----
// Admin suspects coercion/threat or unclear video — keep SOS active!
router.post('/:id/reject-resolve', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE incidents
       SET status = 'ACTIVE'
       WHERE id = $1 AND status = 'PENDING_VERIFICATION'
       RETURNING id`,
      [req.params.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: 'Pending verification incident not found' });
    }

    if (req.app.get('io')) {
      const io = req.app.get('io');
      io.to(`incident:${req.params.id}`).emit('incident:resolution_rejected', {
        incidentId: req.params.id,
        message: 'Command Center could not confirm your safety. SOS remains active.',
      });
      io.to('dashboard').emit('dashboard:resolution_rejected', {
        incidentId: req.params.id,
      });
    }

    return res.json({ message: 'Verification rejected. SOS remains ACTIVE.', id: req.params.id });
  } catch (err) {
    console.error('[Incident Reject Resolve]', err);
    return res.status(500).json({ error: 'Failed to reject resolution request' });
  }
});

// ---- POST /api/incident/:id/resolve ----
// Close/resolve an incident — ADMIN ONLY (prevents coerced cancellation on victim device)
router.post('/:id/resolve', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE incidents SET status = 'RESOLVED', resolved_at = NOW()
       WHERE id = $1 AND status IN ('ACTIVE', 'PENDING_VERIFICATION')
       RETURNING id`,
      [req.params.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: 'Active incident not found' });
    }

    if (req.app.get('io')) {
      req.app.get('io').emit('alert:resolved', { incidentId: req.params.id });
    }

    return res.json({ message: 'Incident verified and resolved', id: req.params.id });
  } catch (err) {
    console.error('[Incident Resolve]', err);
    return res.status(500).json({ error: 'Failed to resolve incident' });
  }
});

module.exports = router;

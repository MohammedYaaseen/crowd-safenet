const express  = require('express');
const router   = express.Router();
const path     = require('path');
const pool     = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { uploadIdCard } = require('../middleware/upload');
const { persistUploadedFile } = require('../config/storage');

// ---- POST /api/volunteer/upload-id ----
// Volunteer uploads their government ID card for admin vetting
router.post('/upload-id', authenticate, requireRole('volunteer'), (req, res) => {
  uploadIdCard(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    try {
      const { storedValue, publicUrl, storage } = await persistUploadedFile(req.file, 'id_cards');
      await pool.query(
        `UPDATE volunteer_profiles SET id_card_url = $1, status = 'PENDING', updated_at = NOW()
         WHERE user_id = $2`,
        [storedValue, req.user.id]
      );
      return res.json({
        message: 'ID card uploaded. Awaiting admin approval.',
        file: publicUrl,
        storage,
      });
    } catch (dbErr) {
      console.error('[Volunteer Upload ID]', dbErr);
      return res.status(500).json({ error: 'ID upload failed' });
    }
  });
});

// ---- GET /api/volunteer/status ----
// Returns volunteer's current vetting status
router.get('/status', authenticate, requireRole('volunteer'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT vp.status, vp.is_active, vp.id_card_url, vp.last_seen_at
       FROM volunteer_profiles vp WHERE vp.user_id = $1`,
      [req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Volunteer profile not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    console.error('[Volunteer Status]', err);
    return res.status(500).json({ error: 'Failed to fetch status' });
  }
});

// ---- POST /api/volunteer/set-active ----
// Toggle volunteer's online/offline availability
router.post('/set-active', authenticate, requireRole('volunteer'), async (req, res) => {
  const { is_active } = req.body;
  if (typeof is_active !== 'boolean') {
    return res.status(400).json({ error: 'is_active must be true or false' });
  }

  try {
    // Only approved volunteers can go active
    const check = await pool.query(
      `SELECT status FROM volunteer_profiles WHERE user_id = $1`,
      [req.user.id]
    );
    if (!check.rows.length || check.rows[0].status !== 'APPROVED') {
      return res.status(403).json({ error: 'Your account must be approved before going active' });
    }

    await pool.query(
      `UPDATE volunteer_profiles SET is_active = $1, updated_at = NOW() WHERE user_id = $2`,
      [is_active, req.user.id]
    );
    return res.json({ message: `You are now ${is_active ? 'ACTIVE' : 'INACTIVE'}` });
  } catch (err) {
    console.error('[Volunteer Set Active]', err);
    return res.status(500).json({ error: 'Failed to update active status' });
  }
});

// ---- POST /api/volunteer/location ----
// Periodic location ping from the volunteer app (every 30-60 seconds)
router.post('/location', authenticate, requireRole('volunteer'), async (req, res) => {
  const { lat, lng } = req.body;
  if (lat == null || lng == null) {
    return res.status(400).json({ error: 'lat and lng required' });
  }

  try {
    await pool.query(
      `UPDATE volunteer_profiles
       SET location = ST_SetSRID(ST_MakePoint($1, $2), 4326)::GEOGRAPHY,
           last_seen_at = NOW(),
           updated_at = NOW()
       WHERE user_id = $3`,
      [lng, lat, req.user.id]
    );
    return res.json({ message: 'Location updated' });
  } catch (err) {
    console.error('[Volunteer Location]', err);
    return res.status(500).json({ error: 'Failed to update location' });
  }
});

module.exports = router;

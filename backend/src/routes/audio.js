const express = require('express');
const router  = express.Router();
const path    = require('path');
const pool    = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { uploadAudioChunk } = require('../middleware/upload');
const { persistUploadedFile, resolveMediaUrl } = require('../config/storage');

// ---- POST /api/audio/chunk/:incidentId ----
// Mobile app posts a raw audio chunk during an active incident
router.post('/chunk/:incidentId', authenticate, requireRole('victim'), (req, res) => {
  uploadAudioChunk(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No audio chunk received' });

    const { incidentId } = req.params;

    try {
      const { storedValue, publicUrl, storage } = await persistUploadedFile(req.file, 'audio');

      // Get current chunk count for this incident
      const countResult = await pool.query(
        `SELECT COUNT(*) FROM audio_chunks WHERE incident_id = $1`,
        [incidentId]
      );
      const chunkIndex = parseInt(countResult.rows[0].count);

      const result = await pool.query(
        `INSERT INTO audio_chunks (incident_id, file_path, chunk_index)
         VALUES ($1, $2, $3) RETURNING id, chunk_index, created_at`,
        [incidentId, storedValue, chunkIndex]
      );
      const chunk = result.rows[0];

      // Notify police dashboard via WebSocket
      if (req.app.get('io')) {
        req.app.get('io').to('dashboard').emit('audio:new_chunk', {
          incidentId,
          chunkId: chunk.id,
          chunkIndex: chunk.chunk_index,
          url: publicUrl,
          timestamp: chunk.created_at,
        });
      }

      return res.status(201).json({ chunk, url: publicUrl, storage });
    } catch (dbErr) {
      console.error('[Audio Chunk]', dbErr);
      return res.status(500).json({ error: 'Failed to save audio chunk' });
    }
  });
});

// ---- GET /api/audio/:incidentId ----
// Police dashboard lists all audio chunks for an incident
router.get('/:incidentId', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, file_path, chunk_index, created_at
       FROM audio_chunks
       WHERE incident_id = $1
       ORDER BY chunk_index ASC`,
      [req.params.incidentId]
    );
    // Map to public URLs (supports both Supabase Storage URLs and local paths)
    const chunks = result.rows.map(row => ({
      ...row,
      url: resolveMediaUrl(row.file_path, '/uploads/audio/'),
    }));
    return res.json(chunks);
  } catch (err) {
    console.error('[Audio List]', err);
    return res.status(500).json({ error: 'Failed to fetch audio chunks' });
  }
});

module.exports = router;

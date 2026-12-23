const jwt  = require('jsonwebtoken');
const pool = require('../config/db');

/**
 * SafeNet Real-Time WebSocket Manager
 *
 * Namespaces / Rooms:
 *   'dashboard'           — police/admin browsers
 *   `volunteer:{userId}`  — individual volunteer device
 *   `incident:{id}`       — all parties subscribed to an active incident
 */
function initSocket(io) {
  // ── Authenticate every socket connection via JWT in handshake ──────────────
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) return next(new Error('Authentication required'));
    try {
      socket.user = jwt.verify(token, process.env.JWT_SECRET);
      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    const { id: userId, role } = socket.user;
    console.log(`[Socket] Connected: ${role} — ${userId} (${socket.id})`);

    // ── Auto-join appropriate room based on role ───────────────────────────
    if (role === 'admin') {
      socket.join('dashboard');
      console.log(`[Socket] Admin ${userId} joined dashboard room`);
    }

    if (role === 'volunteer') {
      socket.join(`volunteer:${userId}`);
      console.log(`[Socket] Volunteer ${userId} joined their personal room`);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // VICTIM EVENTS
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * victim:alert
     * Fires when victim hits SOS — triggers the full alert pipeline.
     * Payload: { lat, lng, incidentId }
     * (incidentId comes from POST /api/incident/trigger REST call done before this)
     */
    socket.on('victim:alert', async ({ lat, lng, incidentId }) => {
      if (role !== 'victim' || !incidentId) return;
      console.log(`[Socket] victim:alert — incident ${incidentId} at (${lat}, ${lng})`);

      // Join incident room for real-time location/status updates.
      // Note: POST /api/incident/trigger already emitted dashboard:new_incident
      // with victim details and nearbyVolunteers count, so we avoid emitting a duplicate
      // event that would overwrite the volunteer count back to 0.
      socket.join(`incident:${incidentId}`);
    });

    /**
     * victim:location_update
     * Streams victim GPS in real-time after alert triggered.
     * Payload: { incidentId, lat, lng }
     */
    socket.on('victim:location_update', ({ incidentId, lat, lng }) => {
      if (role !== 'victim') return;
      io.to(`incident:${incidentId}`).emit('alert:location_update', {
        incidentId, lat, lng, timestamp: new Date().toISOString(),
      });
      io.to('dashboard').emit('alert:location_update', {
        incidentId, lat, lng, timestamp: new Date().toISOString(),
      });
    });

    /**
     * victim:audio_chunk
     * Binary audio blob streamed directly via WebSocket (alternative to HTTP upload).
     * Payload: { incidentId, chunkIndex, buffer (ArrayBuffer) }
     */
    socket.on('victim:audio_chunk', ({ incidentId, chunkIndex, buffer }) => {
      if (role !== 'victim') return;
      // Forward raw chunk to police dashboard for live playback
      io.to('dashboard').emit('audio:new_chunk', {
        incidentId,
        chunkIndex,
        buffer,   // raw ArrayBuffer — dashboard decodes via Web Audio API
        timestamp: new Date().toISOString(),
      });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // VOLUNTEER EVENTS
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * volunteer:accept_alert
     * Volunteer accepts an incoming emergency notification.
     * Payload: { incidentId }
     */
    socket.on('volunteer:accept_alert', async ({ incidentId }) => {
      if (role !== 'volunteer') return;
      console.log(`[Socket] Volunteer ${userId} accepted incident ${incidentId}`);

      try {
        await pool.query(
          `UPDATE incident_volunteers
           SET status = 'ACCEPTED', accepted_at = NOW()
           WHERE incident_id = $1 AND volunteer_id = $2`,
          [incidentId, userId]
        );

        // Join the incident room to receive live location updates
        socket.join(`incident:${incidentId}`);

        // Notify dashboard that a volunteer accepted
        io.to('dashboard').emit('volunteer:accepted', {
          incidentId,
          volunteerId: userId,
          timestamp: new Date().toISOString(),
        });

        // Confirm to the volunteer — send current victim location
        const result = await pool.query(
          `SELECT trigger_lat, trigger_lng FROM incidents WHERE id = $1`,
          [incidentId]
        );
        if (result.rows.length) {
          socket.emit('alert:victim_coords', {
            incidentId,
            lat: result.rows[0].trigger_lat,
            lng: result.rows[0].trigger_lng,
          });
        }
      } catch (err) {
        console.error('[Socket volunteer:accept_alert]', err);
      }
    });

    /**
     * volunteer:location_update
     * Volunteer's moving position — streamed to dashboard while responding.
     * Payload: { incidentId, lat, lng }
     */
    socket.on('volunteer:location_update', ({ incidentId, lat, lng }) => {
      if (role !== 'volunteer') return;
      io.to('dashboard').emit('alert:volunteer_moving', {
        incidentId,
        volunteerId: userId,
        lat, lng,
        timestamp: new Date().toISOString(),
      });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // DISCONNECTION
    // ─────────────────────────────────────────────────────────────────────────
    socket.on('disconnect', () => {
      console.log(`[Socket] Disconnected: ${role} — ${userId}`);
    });
  });
}

module.exports = { initSocket };

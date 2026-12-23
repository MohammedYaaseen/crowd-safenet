require('dotenv').config();
const express    = require('express');
const http       = require('http');
const { Server } = require('socket.io');
const cors       = require('cors');
const path       = require('path');

const { initSocket } = require('./socket/socketManager');

// ── Routes ───────────────────────────────────────────────────────────────────
const authRoutes      = require('./routes/auth');
const volunteerRoutes = require('./routes/volunteer');
const incidentRoutes  = require('./routes/incident');
const adminRoutes     = require('./routes/admin');
const audioRoutes     = require('./routes/audio');

// ── App & HTTP Server ─────────────────────────────────────────────────────────
const app    = express();
const server = http.createServer(app);

// ── Socket.io ─────────────────────────────────────────────────────────────────
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
});
initSocket(io);
app.set('io', io); // make io accessible in route handlers

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve uploaded files (ID cards, audio chunks)
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// Serve the Police/Admin Web Dashboard
app.use(express.static(path.join(__dirname, '../public')));

// ── API Routes ────────────────────────────────────────────────────────────────
app.use('/api/auth',      authRoutes);
app.use('/api/volunteer', volunteerRoutes);
app.use('/api/incident',  incidentRoutes);
app.use('/api/admin',     adminRoutes);
app.use('/api/audio',     audioRoutes);

// ── Health check ─────────────────────────────────────────────────────────────
const pool = require('./config/db');
app.get('/health', async (_req, res) => {
  try {
    const result = await pool.query('SELECT NOW()');
    res.json({ status: 'ok', db_time: result.rows[0].now });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

// SPA fallback — serve dashboard for all unknown routes
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// ── Start ─────────────────────────────────────────────────────────────────────
const { ensureSchema } = require('./config/ensureSchema');
const { isSupabaseStorageConfigured } = require('./config/storage');
const PORT = process.env.PORT || 5000;
server.listen(PORT, async () => {
  console.log(`\n🚀 SafeNet server running at http://localhost:${PORT}`);
  console.log(`📊 Dashboard      → http://localhost:${PORT}/dashboard.html`);
  console.log(`🔌 Socket.io      → ws://localhost:${PORT}`);
  const dbLabel = process.env.DB_URL
    ? 'DB_URL (managed PostgreSQL)'
    : `${process.env.DB_NAME}@${process.env.DB_HOST}`;
  console.log(`💾 DB             → ${dbLabel}`);
  console.log(`☁️  Media Storage  → ${isSupabaseStorageConfigured() ? 'Supabase Storage' : 'Local disk (ephemeral fallback)'}\n`);
  await ensureSchema();
});
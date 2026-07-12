require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_NAME,
});

pool.on('connect', () => console.log('[DB] Connected to PostgreSQL'));
pool.on('error', (err) => console.error('[DB] Unexpected error:', err));

module.exports = pool;

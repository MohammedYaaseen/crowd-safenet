require('dotenv').config();
const { Pool } = require('pg');

const config = process.env.DB_URL 
  ? { 
      connectionString: process.env.DB_URL,
      ssl: process.env.NODE_ENV === 'production' || process.env.DB_URL.includes('supabase') ? { rejectUnauthorized: false } : false
    }
  : {
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      database: process.env.DB_NAME,
    };

const pool = new Pool(config);

pool.on('connect', () => console.log('[DB] Connected to PostgreSQL'));
pool.on('error', (err) => console.error('[DB] Unexpected error:', err));

module.exports = pool;

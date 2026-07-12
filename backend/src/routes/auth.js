const express = require('express');
const router  = express.Router();
const bcrypt  = require('bcrypt');
const jwt     = require('jsonwebtoken');
const pool    = require('../config/db');

// ---- POST /api/auth/register ----
router.post('/register', async (req, res) => {
  const { name, email, phone, password, role } = req.body;

  if (!name || !email || !phone || !password || !role) {
    return res.status(400).json({ error: 'All fields are required' });
  }
  if (!['victim', 'volunteer'].includes(role)) {
    return res.status(400).json({ error: 'Role must be victim or volunteer' });
  }

  try {
    const hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ($1,$2,$3,$4,$5) RETURNING id, name, email, phone, role`,
      [name, email, phone, hash, role]
    );
    const user = result.rows[0];

    // Create volunteer profile entry if role is volunteer
    if (role === 'volunteer') {
      await pool.query(
        `INSERT INTO volunteer_profiles (user_id) VALUES ($1)`,
        [user.id]
      );
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.status(201).json({ user, token });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Email or phone already registered' });
    }
    console.error('[Auth Register]', err);
    return res.status(500).json({ error: 'Registration failed' });
  }
});

// ---- POST /api/auth/login ----
router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password required' });
  }

  try {
    const result = await pool.query(
      `SELECT id, name, email, phone, password, role FROM users WHERE email = $1`,
      [email]
    );
    const user = result.rows[0];
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ error: 'Invalid credentials' });

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    const { password: _pw, ...safeUser } = user;
    return res.json({ user: safeUser, token });
  } catch (err) {
    console.error('[Auth Login]', err);
    return res.status(500).json({ error: 'Login failed' });
  }
});

// ---- GET /api/auth/me ----
const { authenticate } = require('../middleware/auth');
router.get('/me', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, email, phone, role, created_at FROM users WHERE id = $1`,
      [req.user.id]
    );
    return res.json(result.rows[0]);
  } catch (err) {
    console.error('[Auth Me]', err);
    return res.status(500).json({ error: 'Failed to fetch user' });
  }
});

module.exports = router;

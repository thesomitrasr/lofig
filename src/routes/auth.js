'use strict';

const express = require('express');
const { getDb } = require('../db');
const {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  requireAuth,
  MAX_FAILED_LOGINS,
  LOCKOUT_MINUTES,
} = require('../auth');

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.post('/register', (req, res) => {
  const { email, password, fullName, phone, address } = req.body || {};
  if (!email || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'A valid email is required' });
  }
  if (!password || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  if (!fullName || !fullName.trim()) {
    return res.status(400).json({ error: 'Full name is required' });
  }

  const db = getDb();
  try {
    const result = db
      .prepare(
        'INSERT INTO customers (email, password_hash, full_name, phone, address) VALUES (?, ?, ?, ?, ?)'
      )
      .run(email.trim(), hashPassword(password), fullName.trim(), phone || null, address || null);
    const session = createSession(result.lastInsertRowid);
    return res.status(201).json({
      customer: { id: Number(result.lastInsertRowid), email: email.trim(), fullName: fullName.trim() },
      token: session.token,
      expiresAt: session.expiresAt,
    });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    throw err;
  }
});

router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const db = getDb();
  const customer = db
    .prepare(
      'SELECT id, email, password_hash, full_name, failed_logins, locked_until FROM customers WHERE email = ?'
    )
    .get(email.trim());

  // Uniform error for unknown email vs. wrong password so the endpoint
  // doesn't leak which emails have accounts.
  const invalid = () => res.status(401).json({ error: 'Invalid email or password' });

  if (!customer) return invalid();

  if (customer.locked_until && new Date(customer.locked_until) > new Date()) {
    return res.status(423).json({
      error: `Account locked due to repeated failed logins. Try again after ${customer.locked_until}`,
    });
  }

  if (!verifyPassword(password, customer.password_hash)) {
    const failures = customer.failed_logins + 1;
    const lockedUntil =
      failures >= MAX_FAILED_LOGINS
        ? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000).toISOString()
        : null;
    db.prepare('UPDATE customers SET failed_logins = ?, locked_until = ? WHERE id = ?').run(
      lockedUntil ? 0 : failures,
      lockedUntil,
      customer.id
    );
    return invalid();
  }

  db.prepare('UPDATE customers SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(customer.id);
  const session = createSession(customer.id);
  return res.json({
    customer: { id: customer.id, email: customer.email, fullName: customer.full_name },
    token: session.token,
    expiresAt: session.expiresAt,
  });
});

router.post('/logout', requireAuth, (req, res) => {
  destroySession(req.get('authorization').slice(7));
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  const { id, email, full_name, phone, address } = req.customer;
  res.json({ customer: { id, email, fullName: full_name, phone, address } });
});

module.exports = router;

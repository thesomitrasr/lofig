'use strict';

const crypto = require('node:crypto');
const { getDb } = require('./db');

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const KEY_LEN = 64;
const SESSION_TTL_HOURS = 24;
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MINUTES = 15;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, KEY_LEN, SCRYPT_PARAMS);
  return `scrypt:${SCRYPT_PARAMS.N}:${SCRYPT_PARAMS.r}:${SCRYPT_PARAMS.p}:${salt.toString('hex')}:${derived.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [scheme, N, r, p, saltHex, hashHex] = stored.split(':');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(hashHex, 'hex');
  const derived = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
  });
  return crypto.timingSafeEqual(derived, expected);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createSession(customerId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000).toISOString();
  getDb()
    .prepare('INSERT INTO sessions (token_hash, customer_id, expires_at) VALUES (?, ?, ?)')
    .run(hashToken(token), customerId, expiresAt);
  return { token, expiresAt };
}

function destroySession(token) {
  getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

function customerForToken(token) {
  if (!token) return null;
  const row = getDb()
    .prepare(
      `SELECT c.id, c.email, c.full_name, c.phone, c.address, s.expires_at
         FROM sessions s JOIN customers c ON c.id = s.customer_id
        WHERE s.token_hash = ?`
    )
    .get(hashToken(token));
  if (!row) return null;
  if (new Date(row.expires_at) < new Date()) {
    destroySession(token);
    return null;
  }
  return row;
}

// Express middleware: requires a valid `Authorization: Bearer <token>` header
// and attaches the customer to req.customer.
function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const customer = customerForToken(token);
  if (!customer) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  req.customer = customer;
  next();
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  customerForToken,
  requireAuth,
  MAX_FAILED_LOGINS,
  LOCKOUT_MINUTES,
};

// Refresh tokens : seul le hash SHA-256 est stocké en base, lié à une session.
const pool = require('../config/db');

async function storeToken({ userId, sessionId, tokenHash, expiresAt, userAgent, ipAddress }) {
  await pool.query(
    `INSERT INTO refresh_tokens (user_id, session_id, token_hash, expires_at, user_agent, ip_address)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, sessionId || null, tokenHash, expiresAt, userAgent || null, ipAddress || null]
  );
}

async function findValidByHash(tokenHash) {
  const [[row]] = await pool.query(
    `SELECT rt.id, rt.user_id, rt.session_id, rt.revoked_at, u.role, u.is_active, u.must_change_password
       FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
      WHERE rt.token_hash = ? AND rt.revoked_at IS NULL AND rt.expires_at > NOW()
      LIMIT 1`,
    [tokenHash]
  );
  return row || null;
}

/** Retrouve aussi les tokens révoqués : sert à détecter une réutilisation volée. */
async function findAnyByHash(tokenHash) {
  const [[row]] = await pool.query(
    `SELECT id, user_id, session_id, revoked_at, expires_at
       FROM refresh_tokens WHERE token_hash = ? LIMIT 1`,
    [tokenHash]
  );
  return row || null;
}

async function revokeByHash(tokenHash) {
  await pool.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = ? AND revoked_at IS NULL', [tokenHash]);
}

async function revokeBySession(sessionId) {
  if (!sessionId) return;
  await pool.query(
    'UPDATE refresh_tokens SET revoked_at = NOW() WHERE session_id = ? AND revoked_at IS NULL',
    [sessionId]
  );
}

async function revokeAllForUser(userId) {
  await pool.query(
    'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL',
    [userId]
  );
}

module.exports = { storeToken, findValidByHash, findAnyByHash, revokeByHash, revokeBySession, revokeAllForUser };

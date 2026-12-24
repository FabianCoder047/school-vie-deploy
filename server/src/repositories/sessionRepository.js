// Sessions serveur : durée d'inactivité et durée absolue sont stockées et
// contrôlées en base (jamais dans le cookie ni dans le JWT seul).
const pool = require('../config/db');

const INACTIVITE_MIN = 15;
const ABSOLU_HEURES = 8;

async function create({ sessionId, userId, ipAddress, userAgent }) {
  await pool.query(
    `INSERT INTO sessions
       (id, user_id, created_at, last_activity_at, absolute_expires_at, inactivity_expires_at,
        ip_address, user_agent)
     VALUES (?, ?, NOW(), NOW(), DATE_ADD(NOW(), INTERVAL 8 HOUR),
             DATE_ADD(NOW(), INTERVAL 15 MINUTE), ?, ?)`,
    [sessionId, userId, ipAddress || null, userAgent || null]
  );
}

async function findActive(sessionId, { touch = false } = {}) {
  const [[row]] = await pool.query(
    `SELECT s.id, s.user_id, s.created_at, s.last_activity_at, s.absolute_expires_at,
            s.inactivity_expires_at, u.role, u.is_active
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = ?
        AND s.revoked_at IS NULL
        AND s.absolute_expires_at > NOW()
        AND s.inactivity_expires_at > NOW()
        AND u.is_active = 1
      LIMIT 1`,
    [sessionId]
  );
  if (!row) return null;
  if (touch) {
    await pool.query(
      `UPDATE sessions
          SET last_activity_at = NOW(),
              inactivity_expires_at = LEAST(DATE_ADD(NOW(), INTERVAL ${INACTIVITE_MIN} MINUTE), absolute_expires_at)
        WHERE id = ? AND revoked_at IS NULL`,
      [sessionId]
    );
  }
  return row;
}

async function revoke(sessionId) {
  if (!sessionId) return;
  await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE id = ? AND revoked_at IS NULL', [sessionId]);
}

async function revokeAllForUser(userId) {
  await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL', [userId]);
}

async function purgeExpired() {
  await pool.query(
    'DELETE FROM sessions WHERE revoked_at IS NOT NULL OR absolute_expires_at < DATE_SUB(NOW(), INTERVAL 1 DAY)'
  );
}

module.exports = { create, findActive, revoke, revokeAllForUser, purgeExpired, INACTIVITE_MIN, ABSOLU_HEURES };

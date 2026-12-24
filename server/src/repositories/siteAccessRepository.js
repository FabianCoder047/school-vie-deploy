// Barrière d'accès au site : une seule ligne (id = 1), identifiants
// renouvelés chaque lundi, hash bcrypt + secret de cookie.
const pool = require('../config/db');

async function get() {
  const [[row]] = await pool.query(
    'SELECT id, username, password_hash, gate_secret, rotated_at, next_rotation_at FROM site_access WHERE id = 1 LIMIT 1'
  );
  return row || null;
}

async function insert({ username, passwordHash, gateSecret, nextRotationAt }) {
  await pool.query(
    `INSERT IGNORE INTO site_access (id, username, password_hash, gate_secret, rotated_at, next_rotation_at)
     VALUES (1, ?, ?, ?, NOW(), ?)`,
    [username, passwordHash, gateSecret, nextRotationAt]
  );
}

/** Mise à jour atomique : une seule instance gagne la rotation (même en cluster). */
async function rotate({ username, passwordHash, gateSecret, nextRotationAt, force = false }) {
  const sql = force
    ? `UPDATE site_access
          SET username = ?, password_hash = ?, gate_secret = ?, rotated_at = NOW(), next_rotation_at = ?
        WHERE id = 1`
    : `UPDATE site_access
          SET username = ?, password_hash = ?, gate_secret = ?, rotated_at = NOW(), next_rotation_at = ?
        WHERE id = 1 AND next_rotation_at <= NOW()`;
  const [result] = await pool.query(sql, [username, passwordHash, gateSecret, nextRotationAt]);
  return result.affectedRows === 1;
}

module.exports = { get, insert, rotate };

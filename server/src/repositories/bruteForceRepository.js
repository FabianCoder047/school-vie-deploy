// Accès MySQL aux compteurs de force brute, blocages, défis CAPTCHA
// et alertes. Tout est persisté : un redémarrage ne remet rien à zéro.
const pool = require('../config/db');

async function recordEvent({ eventType, ip, accountKey = null, passwordKey = null }) {
  await pool.query(
    `INSERT INTO auth_rate_events (event_type, ip_address, account_key, password_key, created_at)
     VALUES (?, ?, ?, ?, NOW())`,
    [eventType, ip || null, accountKey || null, passwordKey || null]
  );
}

async function countEvents({ eventTypes = null, ip = null, accountKey = null, passwordKey = null, sinceMinutes }) {
  const where = ['created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)'];
  const params = [sinceMinutes];
  if (eventTypes) {
    where.push(`event_type IN (${eventTypes.map(() => '?').join(',')})`);
    params.push(...eventTypes);
  }
  if (ip) { where.push('ip_address = ?'); params.push(ip); }
  if (accountKey) { where.push('account_key = ?'); params.push(accountKey); }
  if (passwordKey) { where.push('password_key = ?'); params.push(passwordKey); }
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS n FROM auth_rate_events WHERE ${where.join(' AND ')}`,
    params
  );
  return Number(row?.n || 0);
}

async function distinctAccountsForIp(ip, sinceMinutes) {
  const [[row]] = await pool.query(
    `SELECT COUNT(DISTINCT account_key) AS n FROM auth_rate_events
      WHERE ip_address = ? AND account_key IS NOT NULL
        AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
    [ip, sinceMinutes]
  );
  return Number(row?.n || 0);
}

async function distinctAccountsForPassword(passwordKey, sinceMinutes) {
  const [[row]] = await pool.query(
    `SELECT COUNT(DISTINCT account_key) AS n FROM auth_rate_events
      WHERE password_key = ? AND account_key IS NOT NULL
        AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
    [passwordKey, sinceMinutes]
  );
  return Number(row?.n || 0);
}

async function findActiveBlock(scope, blockKey) {
  const [[row]] = await pool.query(
    `SELECT id, scope, block_key, reason, created_at, expires_at
       FROM auth_blocks
      WHERE scope = ? AND block_key = ? AND expires_at > NOW()
      LIMIT 1`,
    [scope, blockKey]
  );
  return row || null;
}

async function upsertBlock({ scope, blockKey, reason, minutes }) {
  await pool.query(
    `INSERT INTO auth_blocks (scope, block_key, reason, created_at, expires_at)
     VALUES (?, ?, ?, NOW(), DATE_ADD(NOW(), INTERVAL ? MINUTE))
     ON DUPLICATE KEY UPDATE
       reason = VALUES(reason),
       expires_at = GREATEST(expires_at, DATE_ADD(NOW(), INTERVAL ? MINUTE))`,
    [scope, blockKey, reason, minutes, minutes]
  );
}

async function deleteEventsForAccount(accountKey, sinceMinutes = 15) {
  await pool.query(
    'DELETE FROM auth_rate_events WHERE account_key = ? AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)',
    [accountKey, sinceMinutes]
  );
}

async function createCaptchaChallenge(id, answerHash, minutes) {
  await pool.query(
    'INSERT INTO captcha_challenges (id, answer_hash, expires_at, created_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE), NOW())',
    [id, answerHash, minutes]
  );
}

async function findCaptchaChallenge(id) {
  const [[row]] = await pool.query(
    'SELECT id, answer_hash, expires_at, used_at FROM captcha_challenges WHERE id = ? LIMIT 1',
    [id]
  );
  return row || null;
}

async function consumeCaptchaChallenge(id) {
  await pool.query('UPDATE captcha_challenges SET used_at = NOW() WHERE id = ? AND used_at IS NULL', [id]);
}

async function createAlert(reason, details) {
  await pool.query(
    'INSERT INTO auth_alerts (reason, details, created_at) VALUES (?, ?, NOW())',
    [reason, details ? JSON.stringify(details) : null]
  );
}

async function hasRecentAlert(reason, minutes) {
  const [[row]] = await pool.query(
    'SELECT 1 AS ok FROM auth_alerts WHERE reason = ? AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE) LIMIT 1',
    [reason, minutes]
  );
  return Boolean(row);
}

module.exports = {
  recordEvent,
  countEvents,
  distinctAccountsForIp,
  distinctAccountsForPassword,
  findActiveBlock,
  upsertBlock,
  deleteEventsForAccount,
  createCaptchaChallenge,
  findCaptchaChallenge,
  consumeCaptchaChallenge,
  createAlert,
  hasRecentAlert,
};

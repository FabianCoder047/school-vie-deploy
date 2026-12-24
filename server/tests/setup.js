// =====================================================================
// Tests d'intégration — base de test jetable (school_vie_test_db_004774).
// La base est créée, migrée et seedée au début de la suite puis SUPPRIMÉE
// à la fin. Les tests sont exécutés contre l'application Express réelle
// (pas besoin de serveur HTTP en écoute — supertest utilise l'app).
// =====================================================================
const { execFileSync } = require('child_process');
const path = require('path');
// Charge server/.env (DB_USER, DB_PASSWORD, secrets…) AVANT de surcharger
// avec des valeurs de test (dotenv n'écrase pas les variables déjà définies).
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const request = require('supertest');

// Base jetable par défaut ; un test peut surcharger via TEST_DB_NAME
// (utile pour les suites d'intégration exécutées en parallèle).
process.env.DB_NAME = process.env.TEST_DB_NAME || 'school_vie_test_db_004774';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'AdminTest2026!';
process.env.ADMIN_NOM = 'AdminTest';
process.env.ADMIN_PRENOM = 'Test';
process.env.SCHOOL_NAME = 'École de Test';
process.env.MAIL_DRY_RUN = 'true';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-' + 'a'.repeat(40);
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-' + 'b'.repeat(40);
process.env.LOGIN_MAX_ATTEMPTS = '5';
process.env.LOGIN_LOCK_MINUTES = '30';
process.env.PASSWORD_BREACH_CHECK = 'false';
// En test, le harnais joue le rôle d'un proxy de confiance sur loopback :
// les tests peuvent ainsi simuler plusieurs IP via X-Forwarded-For.
// Les tests de falsification construisent une app avec trustProxy:false.
process.env.TRUSTED_PROXIES = process.env.TEST_TRUSTED_PROXIES ?? '127.0.0.1,::1,::ffff:127.0.0.1';
process.env.COOKIE_SECURE = 'false';
// Suite historique : la barrière Basic est testée explicitement dans
// security-auth.test.js via `app({ siteAccessEnabled: true })`.
process.env.SITE_ACCESS_ENABLED = process.env.TEST_SITE_ACCESS_ENABLED ?? 'false';
// MySQL local sans TLS (caching_sha2_password) : autorise la clé publique RSA.
process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL = 'true';

const mysql = require('mysql2/promise');

async function query(sql, params = [], withDb = true) {
  const config = {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    allowPublicKeyRetrieval: true,
  };
  if (withDb) config.database = process.env.DB_NAME || 'school_vie_test_db_004774';
  const conn = await mysql.createConnection(config);
  try {
    return await conn.query(sql, params);
  } finally {
    await conn.end();
  }
}

/** Crée la base, joue les migrations et le seed. */
async function creerBase() {
  await query(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``, [], false);
  execFileSync('node', [path.join(__dirname, '..', 'src', 'database', 'migrate.js')], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env },
    stdio: 'pipe',
  });
  execFileSync('node', [path.join(__dirname, '..', 'src', 'database', 'seed.js')], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env },
    stdio: 'pipe',
  });
}

/** Supprime la base de test. */
async function supprimerBase() {
  await query(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``, [], false);
}

function app({ trustProxy, siteAccessEnabled } = {}) {
  if (trustProxy !== undefined) process.env.TRUSTED_PROXIES = trustProxy;
  if (siteAccessEnabled !== undefined) process.env.SITE_ACCESS_ENABLED = String(siteAccessEnabled);
  for (const rel of [
    '../src/config/env',
    '../src/app',
    '../src/middlewares/siteAccess',
    '../src/services/siteAccessService',
    '../src/services/sessionService',
  ]) {
    delete require.cache[require.resolve(rel)];
  }
  return require('../src/app');
}

/** Remet à zéro les compteurs/blocages de force brute entre les scénarios de test. */
async function resetBruteForce() {
  await query('DELETE FROM auth_rate_events');
  await query('DELETE FROM auth_blocks');
  await query('DELETE FROM captcha_challenges');
  await query('DELETE FROM auth_alerts');
}

/** Supprime la barrière courante (la prochaine requête en génère une nouvelle). */
async function resetSiteAccess() {
  await query('DELETE FROM site_access');
}

module.exports = { creerBase, supprimerBase, app, query, request, resetBruteForce, resetSiteAccess };

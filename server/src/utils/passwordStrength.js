// Rejet des mots de passe courants / déjà divulgués.
// - Liste locale (vérifiée hors ligne, toujours active)
// - HIBP k-anonymity (SHA-1 tronqué) si PASSWORD_BREACH_CHECK=true
const crypto = require('crypto');
const env = require('../config/env');
const logger = require('./logger');

const COURANTS = new Set([
  'password', 'password123', 'password123!', '12345678', '123456789', '1234567890',
  'qwerty123', 'qwerty123!', 'azerty123', 'azerty123!', 'admin123', 'admin123!',
  'adminadmin', 'administrator', 'letmein', 'welcome1', 'welcome123', 'welcome123!',
  'iloveyou', 'monkey123', 'football', 'baseball', 'dragon123', 'sunshine',
  'school2026', 'school2026!', 'ecole2026', 'ecole2026!', 'testtest', 'changeme',
  'p@ssw0rd', 'p@ssword1', 'passw0rd!', 'admin2026!', 'motdepasse1', 'motdepasse!',
]);

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex').toUpperCase();

function estCourant(password) {
  return COURANTS.has(String(password || '').trim().toLowerCase());
}

async function estDivulgue(password) {
  if (!env.passwordBreachCheck) return false;
  const hash = sha1(password);
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      signal: AbortSignal.timeout(1500),
      headers: { 'User-Agent': 'school-vie-auth-check' },
    });
    if (!res.ok) {
      logger.warn('Vérification HIBP indisponible', { status: res.status });
      return false; // fail-open : la politique locale reste appliquée
    }
    const texte = await res.text();
    return texte.split(/\r?\n/).some((ligne) => ligne.split(':')[0].trim() === suffix);
  } catch (err) {
    logger.warn('Vérification HIBP impossible', { message: err.message });
    return false;
  }
}

async function estRefuse(password) {
  return estCourant(password) || (await estDivulgue(password));
}

module.exports = { estCourant, estDivulgue, estRefuse };

// Barrière d'accès au site avant la SPA / la page de login :
// le navigateur affiche sa fenêtre Basic (WWW-Authenticate) tant que les
// identifiants hebdomadaires du personnel n'ont pas été saisis.
const crypto = require('crypto');
const env = require('../config/env');
const siteAccess = require('../services/siteAccessService');
const sessionService = require('../services/sessionService');
const { readCookie } = require('../utils/cookies');

const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

function realmAscii() {
  return String(env.siteAccess.realm)
    .replace(/[’‘]/g, "'")
    .replace(/[—–]/g, '-')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/["\\]/g, '');
}

function challenge(res) {
  res.set('WWW-Authenticate', `Basic realm="${realmAscii()}", charset="UTF-8"`);
  return res.status(401).json({ message: 'Identifiants d’accès au site requis.' });
}

async function siteAccessGuard(req, res, next) {
  try {
    if (!env.siteAccess.enabled) return next();
    // Healthcheck Docker / Render : doit rester accessible sans identifiants.
    if (req.path === '/api/health' || req.path === '/health') return next();

    const row = await siteAccess.initialiserSiBesoin();
    const cookieSecret = readCookie(req, env.siteAccess.cookieName);
    if (cookieSecret && safeEqual(cookieSecret, row.gate_secret)) {
      return next(); // barrière déjà franchie sur ce navigateur
    }

    const header = String(req.headers.authorization || '');
    if (header.startsWith('Basic ')) {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      if (sep >= 0) {
        const result = await siteAccess.verifier({
          username: decoded.slice(0, sep),
          password: decoded.slice(sep + 1),
          req,
        });
        if (result) {
          sessionService.setGateCookie(res, result.gateSecret);
          // Libère l'en-tête Authorization pour que le client puisse poser
          // son Bearer JWT sur les routes API sans déclencher de nouvelle fenêtre.
          delete req.headers.authorization;
          return next();
        }
      }
    }
    return challenge(res);
  } catch (err) {
    return next(err);
  }
}

module.exports = { siteAccessGuard };

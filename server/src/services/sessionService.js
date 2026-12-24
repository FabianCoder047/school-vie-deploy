// Gestion des sessions serveur : cookie de session (sans date d'expiration)
// + enregistrement en MySQL avec inactivité 15 min et durée absolue 8 h.
const crypto = require('crypto');
const env = require('../config/env');
const sessionRepo = require('../repositories/sessionRepository');
const { readCookie } = require('../utils/cookies');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function cookieOptions() {
  return {
    httpOnly: true,
    secure: env.session.cookieSecure,
    sameSite: 'lax',
    path: '/',
    // Volontairement PAS de maxAge ni expires : cookie de session, effacé
    // à la fermeture du navigateur ; la durée est contrôlée côté serveur.
  };
}

function setSessionCookie(res, secret) {
  res.cookie(env.session.cookieName, secret, cookieOptions());
}

function clearSessionCookie(res) {
  res.clearCookie(env.session.cookieName, cookieOptions());
}

/** Cookie de barrière d'accès au site (tourne chaque lundi). */
function setGateCookie(res, secret) {
  res.cookie(env.siteAccess.cookieName, secret, cookieOptions());
}

function sessionSecretFromRequest(req) {
  return readCookie(req, env.session.cookieName);
}

function sessionIdFromSecret(secret) {
  return secret ? sha256(secret) : null;
}

async function createSession({ userId, req }) {
  const secret = crypto.randomBytes(32).toString('hex');
  const sessionId = sessionIdFromSecret(secret);
  await sessionRepo.create({
    sessionId,
    userId,
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent']?.slice(0, 250),
  });
  return { secret, sessionId };
}

/** Valide une session par son identifiant (issu du JWT ou du cookie). */
async function validateSession(sessionId, { touch = true } = {}) {
  if (!sessionId || !/^[a-f0-9]{64}$/.test(sessionId)) return null;
  return sessionRepo.findActive(sessionId, { touch });
}

/** Résout l'identifiant de session depuis le cookie de session du navigateur. */
async function validateSessionFromCookie(req, { touch = false } = {}) {
  return validateSession(sessionIdFromSecret(sessionSecretFromRequest(req)), { touch });
}

async function revokeSession(sessionId) {
  await sessionRepo.revoke(sessionId);
}

async function revokeAllForUser(userId) {
  await sessionRepo.revokeAllForUser(userId);
}

module.exports = {
  sha256,
  cookieOptions,
  setSessionCookie,
  clearSessionCookie,
  setGateCookie,
  sessionSecretFromRequest,
  sessionIdFromSecret,
  createSession,
  validateSession,
  validateSessionFromCookie,
  revokeSession,
  revokeAllForUser,
};

// Accès aux fichiers uploadés : JWT ET session serveur active (ou cookie
// correspondant), afin qu'un ancien jeton révoqué/expiré soit refusé.
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const sessionService = require('../services/sessionService');
const { ApiError } = require('../utils/ApiError');

async function validateUploadAccess(req, _res, next) {
  try {
    const autorisation = String(req.headers.authorization || '');
    const token = req.query.token || (autorisation.startsWith('Bearer ') ? autorisation.slice(7) : '');
    if (!token) {
      throw ApiError.unauthorized('Authentification requise.', 'AUTH_REQUIRED');
    }
    let payload;
    try {
      payload = jwt.verify(String(token), env.jwt.accessSecret);
    } catch {
      throw ApiError.unauthorized('Session invalide ou expirée.', 'AUTH_REQUIRED');
    }
    const cookieSecret = sessionService.sessionSecretFromRequest(req);
    if (cookieSecret && sessionService.sessionIdFromSecret(cookieSecret) !== payload.sid) {
      throw ApiError.unauthorized('Session invalide ou déconnectée.', 'AUTH_REQUIRED');
    }
    const session = await sessionService.validateSession(payload.sid, { touch: true });
    if (!session) throw ApiError.unauthorized('Session invalide ou expirée.', 'AUTH_REQUIRED');
    req.session = session;
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { validateUploadAccess };

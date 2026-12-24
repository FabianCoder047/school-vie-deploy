// Authentification : vérifie le Bearer access token ET la session serveur
// (révocation, inactivité 15 min, maximum 8 h), puis charge l'utilisateur.
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { ApiError } = require('../utils/ApiError');
const userRepo = require('../repositories/userRepository');
const sessionService = require('../services/sessionService');

async function authenticate(req, _res, next) {
  try {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) {
      throw ApiError.unauthorized('Authentification requise.', 'AUTH_REQUIRED');
    }
    let payload;
    try {
      payload = jwt.verify(token, env.jwt.accessSecret);
    } catch (_err) {
      throw ApiError.unauthorized('Session expirée ou invalide.', 'TOKEN_INVALID');
    }

    // Un cookie de session présent doit correspondre au jeton : empêche
    // toute combinaison de sessions volées / mélangées et protège du CSRF.
    const cookieSecret = sessionService.sessionSecretFromRequest(req);
    if (cookieSecret && sessionService.sessionIdFromSecret(cookieSecret) !== payload.sid) {
      throw ApiError.unauthorized('Session invalide ou déconnectée.', 'SESSION_REVOKED');
    }

    const session = await sessionService.validateSession(payload.sid, { touch: true });
    if (!session) {
      throw ApiError.unauthorized('Session expirée ou révoquée. Veuillez vous reconnecter.', 'SESSION_REVOKED');
    }
    const user = await userRepo.findById(payload.sub);
    if (!user) throw ApiError.unauthorized('Compte introuvable.', 'USER_NOT_FOUND');

    req.session = session;
    req.sessionId = session.id;
    req.user = {
      id: user.id,
      role: user.role,
      nom: user.nom,
      prenom: user.prenom,
      email: user.email,
      telephone: user.telephone,
      mustChangePassword: Boolean(user.must_change_password),
      isActive: Boolean(user.is_active),
    };
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { authenticate };

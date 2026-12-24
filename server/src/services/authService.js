// =====================================================================
// Service d'authentification.
//  - identifiant = e-mail OU téléphone (insensible à la casse pour l'e-mail)
//  - réponse identique que l'identifiant existe ou non (pas de fuite)
//  - sessions serveur (inactivité 15 min, absolu 8 h, révocation réelle)
//  - refresh tokens opaques, hachés SHA-256, rotatifs, liés à la session
//  - force brute : services/bruteForceService (MySQL persistant)
// =====================================================================
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { ApiError } = require('../utils/ApiError');
const pool = require('../config/db');
const userRepo = require('../repositories/userRepository');
const refreshRepo = require('../repositories/refreshTokenRepository');
const resetRepo = require('../repositories/passwordResetRepository');
const audit = require('../repositories/auditRepository');
const sessionService = require('./sessionService');
const brute = require('./bruteForceService');
const maintenanceService = require('./maintenanceService');
const { sendMail } = require('../config/mailer');
const { welcomeCredentialsTemplate } = require('../templates/welcomeCredentialsTemplate');
const { resetPasswordTemplate } = require('../templates/resetPasswordTemplate');
const { securityAlertTemplate } = require('../templates/securityAlertTemplate');
const { estRefuse: passwordEstRefuse } = require('../utils/passwordStrength');
const logger = require('../utils/logger');

// Hash factice pour égaliser le temps de réponse quand l'identifiant n'existe pas.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 12);
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function parseDurationMs(spec) {
  const match = /^(\d+)\s*([smhd])$/.exec(String(spec).trim());
  if (!match) return 7 * 24 * 3600 * 1000;
  const n = Number(match[1]);
  const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]];
  return n * unit;
}

function signAccessToken(user, sessionId) {
  return jwt.sign({ sub: user.id, role: user.role, sid: sessionId }, env.jwt.accessSecret, {
    expiresIn: env.jwt.accessExpiresIn,
  });
}

async function issueTokenPair(user, sessionId, req) {
  const refreshToken = crypto.randomBytes(48).toString('hex');
  const refreshExpiresAt = new Date(Date.now() + parseDurationMs(env.jwt.refreshExpiresIn));
  await refreshRepo.storeToken({
    userId: user.id,
    sessionId,
    tokenHash: sha256(refreshToken),
    expiresAt: refreshExpiresAt,
    userAgent: req?.headers?.['user-agent']?.slice(0, 250),
    ipAddress: req?.ip,
  });
  return { accessToken: signAccessToken(user, sessionId), refreshToken };
}

/** Ouvre une nouvelle session serveur + paire de jetons. */
async function openSession(user, req) {
  const { secret, sessionId } = await sessionService.createSession({ userId: user.id, req });
  const tokens = await issueTokenPair(user, sessionId, req);
  return { ...tokens, sessionSecret: secret, sessionId, user: publicUser(user) };
}

function publicUser(user) {
  return {
    id: user.id,
    role: user.role,
    nom: user.nom,
    prenom: user.prenom,
    email: user.email,
    telephone: user.telephone,
    mustChangePassword: Boolean(user.must_change_password),
    lastLoginAt: user.last_login_at,
  };
}

async function notifierSiActiviteSuspecte(user, req) {
  try {
    const [precedents] = await pool.query(
      `SELECT ip_address, created_at FROM audit_logs
        WHERE user_id = ? AND action = 'LOGIN' AND ip_address IS NOT NULL
        ORDER BY created_at DESC, id DESC LIMIT 1`,
      [user.id]
    );
    const precedent = precedents[0];
    const ipActuelle = String(req?.ip || 'inconnue');
    if (precedent && precedent.ip_address !== ipActuelle) {
      await audit.log({
        userId: user.id,
        action: 'SUSPICIOUS_LOGIN',
        newValues: { ipPrecedente: precedent.ip_address, ipActuelle },
        ipAddress: ipActuelle,
      });
      if (user.email) {
        await sendMail({
          to: user.email,
          subject: "Activité de connexion inhabituelle — EPL ENFANTS DE L'ESPOIR",
          html: securityAlertTemplate({
            prenom: user.prenom,
            titre: 'Nouvelle connexion depuis une adresse IP inhabituelle',
            details: `IP précédente : ${precedent.ip_address} (${precedent.created_at})<br>IP actuelle : ${ipActuelle}.`,
          }),
        }).catch((err) => logger.warn('Notification de connexion suspecte impossible', { message: err.message }));
      }
    }
  } catch (err) {
    logger.warn('Contrôle d’activité suspecte impossible', { message: err.message });
  }
}

async function login(identifier, password, req) {
  const accountKey = await brute.resolveAccountKey(identifier);
  const user = await userRepo.findWithSecretsByIdentifier(identifier);

  // Comparaison bcrypt même si l'utilisateur n'existe pas (timing constant).
  const hash = user ? user.password_hash : DUMMY_HASH;
  const passwordOk = await bcrypt.compare(password, hash);

  if (!user || !passwordOk) {
    await brute.recordFailure({ req, action: 'LOGIN', accountKey, password });
    await audit.log({ userId: user?.id || null, action: 'LOGIN_FAILED', ipAddress: req?.ip });
    throw ApiError.unauthorized('Identifiants invalides.', 'INVALID_CREDENTIALS');
  }

  await brute.recordSuccess({ accountKey });

  if (!user.is_active) {
    throw ApiError.forbidden('Ce compte est désactivé. Contactez votre établissement.', 'ACCOUNT_DISABLED');
  }

  // Maintenance : seul l'administrateur peut se connecter.
  if (user.role !== 'ADMIN' && (await maintenanceService.estActive())) {
    await audit.log({ userId: user.id, action: 'MAINTENANCE_LOGIN_BLOCKED', ipAddress: req?.ip });
    throw ApiError.serviceUnavailable(
      'Le site est actuellement en maintenance. Seul l’administrateur peut se connecter — réessayez à la fin de la maintenance.',
      'MAINTENANCE'
    );
  }

  await userRepo.resetFailedLogin(user.id);

  await notifierSiActiviteSuspecte(user, req);
  await audit.log({ userId: user.id, action: 'LOGIN', ipAddress: req?.ip });
  return openSession(user, req);
}

async function refresh(refreshTokenRaw, req) {
  if (!refreshTokenRaw) throw ApiError.unauthorized('Session expirée.', 'REFRESH_MISSING');
  const tokenHash = sha256(refreshTokenRaw);
  const found = await refreshRepo.findValidByHash(tokenHash);
  if (!found) {
    // Réutilisation d'un refresh token déjà utilisé = vol probable : on tue
    // toute la session et tous ses refresh tokens.
    const ancien = await refreshRepo.findAnyByHash(tokenHash);
    if (ancien?.revoked_at) {
      await sessionService.revokeSession(ancien.session_id);
      await refreshRepo.revokeBySession(ancien.session_id);
      await brute.alert('REFRESH_REUSE_DETECTED', { ip: brute.clientIp(req), sessionId: ancien.session_id });
      await audit.log({ userId: ancien.user_id, action: 'REFRESH_REUSE_DETECTED', ipAddress: req?.ip });
    }
    throw ApiError.unauthorized('Session expirée. Veuillez vous reconnecter.', 'REFRESH_INVALID');
  }

  const session = await sessionService.validateSession(found.session_id, { touch: true });
  if (!session) {
    await refreshRepo.revokeBySession(found.session_id);
    throw ApiError.unauthorized('Session expirée ou révoquée. Veuillez vous reconnecter.', 'SESSION_REVOKED');
  }

  const cookieSecret = sessionService.sessionSecretFromRequest(req);
  if (cookieSecret && sessionService.sessionIdFromSecret(cookieSecret) !== found.session_id) {
    await sessionService.revokeSession(found.session_id);
    await refreshRepo.revokeBySession(found.session_id);
    await audit.log({ userId: found.user_id, action: 'SESSION_MISMATCH', ipAddress: req?.ip });
    throw ApiError.unauthorized('Session invalide. Veuillez vous reconnecter.', 'SESSION_REVOKED');
  }

  const user = await userRepo.findById(found.user_id);
  if (!user) throw ApiError.unauthorized('Session expirée. Veuillez vous reconnecter.', 'REFRESH_INVALID');

  if (user.role !== 'ADMIN' && (await maintenanceService.estActive())) {
    await audit.log({ userId: user.id, action: 'MAINTENANCE_REFRESH_BLOCKED', ipAddress: req?.ip });
    throw ApiError.serviceUnavailable(
      'Le site est actuellement en maintenance. Seul l’administrateur peut se connecter.',
      'MAINTENANCE'
    );
  }

  // Rotation : l'ancien token est révoqué définitivement.
  await refreshRepo.revokeByHash(tokenHash);
  const tokens = await issueTokenPair(user, session.id, req);
  return { ...tokens, user: publicUser(user) };
}

async function logout(refreshTokenRaw, req) {
  const sessionIds = new Set();
  const cookieSecret = sessionService.sessionSecretFromRequest(req);
  if (cookieSecret) sessionIds.add(sessionService.sessionIdFromSecret(cookieSecret));

  if (refreshTokenRaw) {
    const tokenHash = sha256(refreshTokenRaw);
    const row = await refreshRepo.findAnyByHash(tokenHash);
    if (row?.session_id) sessionIds.add(row.session_id);
    await refreshRepo.revokeByHash(tokenHash);
  }
  const header = String(req?.headers?.authorization || '');
  if (header.startsWith('Bearer ')) {
    try {
      const payload = jwt.verify(header.slice(7), env.jwt.accessSecret, { ignoreExpiration: true });
      if (payload?.sid) sessionIds.add(payload.sid);
    } catch { /* jeton invalide : ignoré */ }
  }

  for (const sid of sessionIds) {
    await sessionService.revokeSession(sid);
    await refreshRepo.revokeBySession(sid);
  }
  if (sessionIds.size) {
    await audit.log({ action: 'LOGOUT', newValues: { sessions: sessionIds.size }, ipAddress: req?.ip });
  }
  return { success: true, sessionsRevoked: sessionIds.size };
}

async function me(userId, req) {
  const user = await userRepo.findById(userId);
  if (!user) throw ApiError.notFound('Utilisateur introuvable.');
  return { ...publicUser(user), session: req?.session ? {
    expiresAt: req.session.inactivity_expires_at,
    absoluteExpiresAt: req.session.absolute_expires_at,
  } : undefined };
}

async function verifierPolitiqueMotDePasse(nouveau) {
  if (await passwordEstRefuse(nouveau)) {
    throw ApiError.badRequest('Ce mot de passe est trop courant ou a déjà été divulgué. Choisissez-en un autre.', 'WEAK_PASSWORD');
  }
}

async function changePassword(userId, currentPassword, newPassword, req) {
  const secrets = await userRepo.findWithSecretsById(userId);
  if (!secrets) throw ApiError.notFound('Utilisateur introuvable.');
  const accountKey = brute.accountKeyForUser(userId);

  const ok = await bcrypt.compare(currentPassword, secrets.password_hash);
  if (!ok) {
    await brute.recordFailure({ req, action: 'CHANGE_PASSWORD', accountKey, password: currentPassword });
    await audit.log({ userId, action: 'CURRENT_PASSWORD_INVALID', ipAddress: req?.ip });
    throw ApiError.badRequest('Mot de passe actuel incorrect.', 'CURRENT_PASSWORD_INVALID');
  }
  await brute.recordSuccess({ accountKey });
  await verifierPolitiqueMotDePasse(newPassword);

  const newHash = await bcrypt.hash(newPassword, 12);
  await userRepo.updatePassword(userId, newHash);
  // Toutes les sessions et tous les refresh tokens de l'utilisateur sont révoqués.
  await sessionService.revokeAllForUser(userId);
  await refreshRepo.revokeAllForUser(userId);
  await audit.log({ userId, action: 'PASSWORD_CHANGED', entity: 'users', entityId: userId, ipAddress: req?.ip });
  if (secrets.email) {
    await sendMail({
      to: secrets.email,
      subject: "Mot de passe modifié — EPL ENFANTS DE L'ESPOIR",
      html: securityAlertTemplate({
        prenom: secrets.prenom,
        titre: 'Votre mot de passe a été modifié',
        details: 'Si vous n’êtes pas à l’origine de cette modification, contactez immédiatement l’administrateur.',
      }),
    }).catch((err) => logger.warn('Notification changement de mot de passe impossible', { message: err.message }));
  }

  // Session fraîche pour que l'utilisateur reste connecté sur l'appareil courant.
  const freshUser = await userRepo.findById(userId);
  return openSession(freshUser, req);
}

async function forgotPassword(identifier, req) {
  await brute.recordFailure({ req, action: 'FORGOT', accountKey: await brute.resolveAccountKey(identifier) });
  const user = await userRepo.findWithSecretsByIdentifier(identifier);
  // Réponse toujours identique, que le compte existe ou non.
  if (user && user.is_active && user.email) {
    await brute.recordSuccess({ accountKey: brute.accountKeyForUser(user.id) });
    const resetToken = crypto.randomBytes(32).toString('hex');
    await resetRepo.storeResetToken({
      userId: user.id,
      tokenHash: sha256(resetToken),
      expiresAt: new Date(Date.now() + env.resetPassword.expiresMinutes * 60_000),
    });
    const separator = env.resetPassword.url.includes('?') ? '&' : '?';
    const resetUrl = `${env.resetPassword.url}${separator}token=${resetToken}`;
    const html = resetPasswordTemplate({
      prenom: user.prenom,
      nom: user.nom,
      resetUrl,
      expiresMinutes: env.resetPassword.expiresMinutes,
    });
    try {
      await sendMail({ to: user.email, subject: "EPL ENFANTS DE L'ESPOIR — réinitialisation de votre mot de passe", html });
    } catch (err) {
      logger.error('Échec de l’envoi du mail de réinitialisation', { message: err.message, userId: user.id });
    }
    await audit.log({ userId: user.id, action: 'PASSWORD_RESET_REQUESTED', ipAddress: req?.ip });
  }
  return { message: 'Si un compte correspond, un e-mail de réinitialisation vient d’être envoyé.' };
}

async function resetPassword(token, newPassword, req) {
  const found = await resetRepo.findValidByHash(sha256(String(token || '')));
  if (!found) {
    await brute.recordFailure({ req, action: 'RESET' });
    throw ApiError.badRequest('Lien de réinitialisation invalide ou expiré.', 'RESET_TOKEN_INVALID');
  }
  await verifierPolitiqueMotDePasse(newPassword);
  const newHash = await bcrypt.hash(newPassword, 12);
  await userRepo.updatePassword(found.user_id, newHash);
  await resetRepo.markUsed(found.id);
  // Toutes les sessions existantes sont révoquées.
  await sessionService.revokeAllForUser(found.user_id);
  await refreshRepo.revokeAllForUser(found.user_id);
  await audit.log({ userId: found.user_id, action: 'PASSWORD_RESET_DONE', entity: 'users', entityId: found.user_id, ipAddress: req?.ip });
  const user = await userRepo.findById(found.user_id);
  if (user?.email) {
    await sendMail({
      to: user.email,
      subject: "Mot de passe réinitialisé — EPL ENFANTS DE L'ESPOIR",
      html: securityAlertTemplate({
        prenom: user.prenom,
        titre: 'Votre mot de passe a été réinitialisé',
        details: 'Toutes vos sessions ont été fermées. Si vous n’êtes pas à l’origine de cette action, contactez l’administrateur.',
      }),
    }).catch((err) => logger.warn('Notification réinitialisation impossible', { message: err.message }));
  }
  return { message: 'Mot de passe réinitialisé. Vous pouvez vous connecter.' };
}

async function sendWelcomeCredentials({ user, password }) {
  const loginUrl = env.clientUrl;
  const html = welcomeCredentialsTemplate({
    prenom: user.prenom,
    nom: user.nom,
    identifier: user.email || user.telephone,
    password,
    loginUrl,
  });
  if (user.email) {
    return sendMail({ to: user.email, subject: "EPL ENFANTS DE L'ESPOIR — vos identifiants de connexion", html });
  }
  logger.info(`Compte sans e-mail (${user.telephone}) : identifiants non envoyés par mail.`);
  return { delivered: false, dryRun: env.smtp.dryRun, skipped: true };
}

module.exports = {
  login,
  refresh,
  logout,
  me,
  changePassword,
  forgotPassword,
  resetPassword,
  sendWelcomeCredentials,
  verifierPolitiqueMotDePasse,
};

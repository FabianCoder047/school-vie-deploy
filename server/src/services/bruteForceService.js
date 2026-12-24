// =====================================================================
// Protection persistante contre la force brute (MySQL, survit au
// redémarrage et fonctionne en multi-instances).
//
// Dimensions :
//  - IP (req.ip seul ; X-Forwarded-For ignoré sauf proxy de confiance) :
//    5 échecs / 15 min → 6e tentative bloquée 15 min.
//  - Compte toutes IP confondues : 5 échecs / 15 min → CAPTCHA + délais
//    croissants, JAMAIS de blocage définitif (pas de DoS sur un utilisateur).
//  - Global : limite absolue + détection de pics anormaux et de « password
//    spraying » (même mot de passe testé sur plusieurs comptes) → alerte + CAPTCHA.
//
// Appliqué à : barrière Basic du site, login, forgot/reset password,
// changement de mot de passe, création de comptes et API mobile.
// =====================================================================
const crypto = require('crypto');
const env = require('../config/env');
const { ApiError } = require('../utils/ApiError');
const repo = require('../repositories/bruteForceRepository');
const userRepo = require('../repositories/userRepository');
const audit = require('../repositories/auditRepository');
const logger = require('../utils/logger');
const { sendMail } = require('../config/mailer');

const cfg = env.bruteForce;
const hmac = (value) => crypto.createHmac('sha256', env.jwt.refreshSecret).update(String(value)).digest('hex');
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

const IP_ACTIONS = new Set(['LOGIN', 'FORGOT', 'RESET', 'SITE_ACCESS', 'CHANGE_PASSWORD', 'REGISTER']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function clientIp(req) {
  return String(req?.ip || 'inconnue').slice(0, 45);
}

function accountKeyForUser(userId) {
  return `user:${userId}`;
}

async function resolveAccountKey(identifier) {
  if (!identifier) return null;
  const normalize = String(identifier).trim().toLowerCase();
  if (!normalize) return null;
  const user = await userRepo.findWithSecretsByIdentifier(normalize);
  return user ? accountKeyForUser(user.id) : `ident:${normalize}`;
}

function passwordKey(password) {
  return password ? hmac(password) : null;
}

async function alert(reason, details) {
  try {
    if (await repo.hasRecentAlert(reason, 15)) return; // anti-spam : 1 alerte / 15 min
    await repo.createAlert(reason, details);
    await audit.log({ action: 'BRUTE_FORCE_ALERT', newValues: { reason, ...details }, ipAddress: details?.ip || null });
    logger.error(`Alerte force brute : ${reason}`, details);
    // Notification best-effort aux administrateurs, sans jamais faire échouer l'auth.
    const destinataires = env.securityAlertEmail
      ? [env.securityAlertEmail]
      : await userRepo.listAdminEmails();
    for (const to of destinataires) {
      try {
        await sendMail({
          to,
          subject: `Alerte de sécurité — ${reason}`,
          html: `<p>Alerte de sécurité (EPL ENFANTS DE L'ESPOIR) : <strong>${reason}</strong></p><pre>${JSON.stringify(details, null, 2)}</pre>`,
        });
      } catch (err) {
        logger.warn('Notification d’alerte impossible', { message: err.message });
      }
    }
  } catch (err) {
    logger.error('Écriture alerte force brute impossible', { message: err.message });
  }
}

async function verifierLimiteGlobale() {
  const total = await repo.countEvents({ sinceMinutes: cfg.globalWindowMinutes });
  const precedent = await repo.countEvents({ sinceMinutes: cfg.globalWindowMinutes * 2 }) - total;
  if (total >= cfg.globalMaxFailures) {
    await repo.upsertBlock({ scope: 'GLOBAL', blockKey: '*', reason: 'GLOBAL_LIMIT', minutes: cfg.globalBlockMinutes });
    await alert('GLOBAL_LIMIT', { total, fenetreMinutes: cfg.globalWindowMinutes });
    return { blocked: true, retryAfter: cfg.globalBlockMinutes * 60 };
  }
  if (total >= cfg.globalMinSurge && total >= precedent * cfg.globalSurgeRatio) {
    await repo.upsertBlock({ scope: 'GLOBAL', blockKey: 'CAPTCHA', reason: 'GLOBAL_SURGE', minutes: 30 });
    await alert('GLOBAL_SURGE', { total, precedent });
  }
  return { blocked: false };
}

/** Vérifie les blocages et calcule les exigences avant traitement d'une tentative. */
async function check({ req, action = 'LOGIN', accountKey = null }) {
  const ip = clientIp(req);
  const global = await verifierLimiteGlobale();
  if (global.blocked) {
    const err = ApiError.tooManyRequests(
      'Trop de tentatives sur le service. Réessayez dans quelques minutes.',
      'GLOBAL_RATE_LIMITED',
      global.retryAfter
    );
    throw err;
  }

  for (const [scope, cle] of [['IP', ip], ['ACCOUNT', accountKey], ['GLOBAL', '*']]) {
    if (!cle) continue;
    const bloc = await repo.findActiveBlock(scope, cle);
    if (!bloc) continue;
    if (bloc.reason === 'PASSWORD_SPRAY' || bloc.reason === 'GLOBAL_SURGE') {
      // Mode CAPTCHA global : on ne bloque pas les utilisateurs légitimes.
      continue;
    }
    const reste = Math.max(1, Math.ceil((new Date(bloc.expires_at).getTime() - Date.now()) / 1000));
    throw ApiError.tooManyRequests(
      scope === 'IP'
        ? 'Trop de tentatives depuis cette adresse IP. Réessayez dans 15 minutes.'
        : 'Trop de tentatives. Réessayez plus tard.',
      scope === 'IP' ? 'IP_BLOCKED' : 'RATE_LIMITED',
      reste
    );
  }

  const globalCaptcha = await repo.findActiveBlock('GLOBAL', 'CAPTCHA');
  const accountFailures = accountKey
    ? await repo.countEvents({ eventTypes: ['LOGIN', 'SITE_ACCESS', 'CHANGE_PASSWORD'], accountKey, sinceMinutes: cfg.accountWindowMinutes })
    : 0;
  const captchaRequired = Boolean(globalCaptcha) || accountFailures >= cfg.accountCaptchaThreshold;

  // Délais croissants par compte (jamais de blocage définitif) : 1 s, 2 s, 4 s, 8 s, 15 s max.
  let delayMs = 0;
  if (accountFailures >= cfg.accountCaptchaThreshold) {
    const palier = Math.min(4, accountFailures - cfg.accountCaptchaThreshold);
    delayMs = Math.min(15000, 1000 * (2 ** palier));
  }
  return { captchaRequired, delayMs, accountFailures, ip };
}

/** Enregistre un échec et met à jour les blocages / alertes persistants. */
async function recordFailure({ req, action = 'LOGIN', accountKey = null, password = null }) {
  const ip = clientIp(req);
  const clePwd = IP_ACTIONS.has(action) ? passwordKey(password) : null;
  await repo.recordEvent({ eventType: action, ip, accountKey, passwordKey: clePwd });

  // 1. Règle par IP : 5 échecs → 6e tentative bloquée 15 min.
  if (IP_ACTIONS.has(action)) {
    const echecsIp = await repo.countEvents({ eventTypes: [...IP_ACTIONS], ip, sinceMinutes: cfg.ipWindowMinutes });
    if (echecsIp >= cfg.ipMaxFailures) {
      await repo.upsertBlock({ scope: 'IP', blockKey: ip, reason: 'IP_FAILED_LOGINS', minutes: cfg.ipBlockMinutes });
      await audit.log({ action: 'BRUTE_FORCE_IP_BLOCKED', newValues: { echecs: echecsIp }, ipAddress: ip });
      logger.warn('Blocage IP après échecs répétés', { ip, echecs: echecsIp });
    }
    // Une IP qui vise de nombreux comptes distincts = scanning / spraying.
    const comptesIp = await repo.distinctAccountsForIp(ip, cfg.ipWindowMinutes);
    if (comptesIp >= 10) {
      await repo.upsertBlock({ scope: 'IP', blockKey: ip, reason: 'IP_ACCOUNT_SPRAY', minutes: cfg.ipBlockMinutes });
      await alert('IP_ACCOUNT_SPRAY', { ip, comptesDistincts: comptesIp });
    }
  }

  // 2. Règle par compte (toutes IP) : CAPTCHA + délais via check(), sans verrou permanent.
  if (accountKey) {
    const echecsCompte = await repo.countEvents({
      eventTypes: ['LOGIN', 'SITE_ACCESS', 'CHANGE_PASSWORD'], accountKey, sinceMinutes: cfg.accountWindowMinutes,
    });
    if (echecsCompte === cfg.accountCaptchaThreshold) {
      await audit.log({ action: 'BRUTE_FORCE_ACCOUNT_CHALLENGE', newValues: { accountKey, echecs: echecsCompte }, ipAddress: ip });
    }
  }

  // 3. Password spraying : un même mot de passe essayé sur plusieurs comptes.
  if (clePwd) {
    const comptesPwd = await repo.distinctAccountsForPassword(clePwd, cfg.sprayWindowMinutes);
    if (comptesPwd >= cfg.sprayDistinctAccounts) {
      await repo.upsertBlock({ scope: 'GLOBAL', blockKey: 'CAPTCHA', reason: 'PASSWORD_SPRAY', minutes: 30 });
      await alert('PASSWORD_SPRAY', { comptesDistincts: comptesPwd, fenetreMinutes: cfg.sprayWindowMinutes, ip });
    }
  }

  await verifierLimiteGlobale();
}

/** Connexion réussie : on efface les échecs de ce compte (fenêtre récente). */
async function recordSuccess({ accountKey }) {
  if (accountKey) await repo.deleteEventsForAccount(accountKey, 15);
}

/** CAPTCHA local (fallback) ou Cloudflare Turnstile si configuré. */
async function issueCaptcha() {
  if (cfg.turnstileSecret) return { provider: 'turnstile', required: true };
  const a = crypto.randomInt(1, 10);
  const b = crypto.randomInt(1, 10);
  const id = crypto.randomBytes(24).toString('hex');
  await repo.createCaptchaChallenge(id, sha256(String(a + b)), cfg.captchaMinutes);
  return {
    provider: 'local',
    captchaId: id,
    question: `Combien font ${a} + ${b} ?`,
    expiresInSeconds: cfg.captchaMinutes * 60,
  };
}

async function verifyCaptcha(req) {
  if (cfg.turnstileSecret) {
    const token = req.body?.captchaToken;
    if (!token) throw ApiError.captchaRequired('Vérification anti-bot requise.', await issueCaptcha());
    try {
      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: cfg.turnstileSecret, response: token, remoteip: clientIp(req) }),
        signal: AbortSignal.timeout(3000),
      });
      const data = await res.json();
      if (!data.success) throw ApiError.captchaRequired('Vérification anti-bot échouée.', await issueCaptcha());
      return;
    } catch (err) {
      if (err?.code === 'CAPTCHA_REQUIRED') throw err;
      logger.warn('Turnstile indisponible', { message: err.message });
      throw ApiError.badRequest('Vérification anti-bot momentanément indisponible.', 'CAPTCHA_UNAVAILABLE');
    }
  }

  const { captchaId, captchaAnswer } = req.body || {};
  const challenge = captchaId ? await repo.findCaptchaChallenge(String(captchaId)) : null;
  const attendu = challenge ? Buffer.from(challenge.answer_hash, 'hex') : null;
  const recu = captchaAnswer !== undefined && captchaAnswer !== null
    ? Buffer.from(sha256(String(captchaAnswer).trim()), 'hex')
    : null;
  const valide = Boolean(
    challenge && !challenge.used_at && new Date(challenge.expires_at).getTime() > Date.now()
    && attendu && recu && attendu.length === recu.length && crypto.timingSafeEqual(attendu, recu)
  );
  if (!valide) {
    throw ApiError.captchaRequired('Réponse de vérification invalide ou expirée.', await issueCaptcha());
  }
  await repo.consumeCaptchaChallenge(String(captchaId));
}

module.exports = {
  clientIp,
  accountKeyForUser,
  resolveAccountKey,
  passwordKey,
  check,
  recordFailure,
  recordSuccess,
  issueCaptcha,
  verifyCaptcha,
  alert,
  sleep,
};

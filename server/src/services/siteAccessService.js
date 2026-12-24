// =====================================================================
// Barrière d'accès au site (Basic Auth du navigateur) avant même la page
// de connexion :
//  - identifiants générés automatiquement et envoyés par e-mail au
//    personnel (DIRECTEUR, SECRETAIRE, PROFESSEUR, COMPTABLE)
//  - renouvellement automatique chaque lundi (et au réveil du serveur
//    si la rotation était dépassée), avec nouvel e-mail au personnel
//  - protection par les mêmes compteurs anti-force-brute persistants
// =====================================================================
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const env = require('../config/env');
const repo = require('../repositories/siteAccessRepository');
const userRepo = require('../repositories/userRepository');
const audit = require('../repositories/auditRepository');
const brute = require('./bruteForceService');
const { sendMail } = require('../config/mailer');
const { generateDefaultPassword } = require('../utils/password');
const { siteAccessTemplate } = require('../templates/siteAccessTemplate');
const logger = require('../utils/logger');

const ACCOUNT_KEY = 'site:access';

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Prochain lundi à 00:00 (heure du serveur), strictement dans le futur. */
function prochainLundi(depuis = new Date()) {
  const d = new Date(depuis);
  d.setHours(0, 0, 0, 0);
  let delta = (8 - d.getDay()) % 7; // 1 = lundi
  if (delta === 0) delta = 7;
  d.setDate(d.getDate() + delta);
  return d;
}

function formaterDate(d) {
  return new Date(d).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
}

async function envoyerAuPersonnel({ username, password, nextRotationAt }) {
  const destinataires = await userRepo.listStaffEmails();
  if (destinataires.length === 0) {
    logger.warn('Aucun e-mail de personnel trouvé : identifiants d’accès au site non envoyés.');
    return 0;
  }
  const html = siteAccessTemplate({
    username,
    password,
    prochaineRotation: formaterDate(nextRotationAt),
    loginUrl: env.clientUrl,
  });
  let envoyes = 0;
  for (const to of destinataires) {
    try {
      await sendMail({
        to,
        subject: "Accès au site — identifiants de la semaine — EPL ENFANTS DE L'ESPOIR",
        html,
      });
      envoyes += 1;
    } catch (err) {
      logger.error('Échec de l’envoi des identifiants d’accès au site', { message: err.message, to });
    }
  }
  return envoyes;
}

async function genererIdentifiants() {
  const username = `${env.siteAccess.usernamePrefix}-${crypto.randomBytes(3).toString('hex')}`;
  const password = generateDefaultPassword();
  const passwordHash = await bcrypt.hash(password, 12);
  const gateSecret = crypto.randomBytes(32).toString('hex');
  const prochaineRotation = prochainLundi();
  return { username, password, passwordHash, gateSecret, nextRotationAt: prochaineRotation };
}

/** Initialise la barrière au premier accès si aucune ligne n'existe. */
async function initialiserSiBesoin() {
  let row = await repo.get();
  if (row) return row;
  const generates = await genererIdentifiants();
  await repo.insert(generates);
  row = await repo.get();
  if (!row) throw new Error('Impossible d’initialiser les identifiants d’accès au site.');
  await envoyerAuPersonnel(generates);
  await audit.log({
    action: 'SITE_ACCESS_INITIALIZED',
    newValues: { username: generates.username, prochaineRotation: generates.nextRotationAt },
  });
  return row;
}

/** Renouvelle les identifiants (automatique le lundi, ou manuel force=true). */
async function renouveler({ force = false } = {}) {
  const row = await repo.get();
  if (!row && !force) return initialiserSiBesoin();
  if (row && !force && new Date(row.next_rotation_at).getTime() > Date.now()) return null;

  const generates = await genererIdentifiants();
  const applique = await repo.rotate({ ...generates, force });
  if (!applique) return null; // une autre instance a déjà renouvelé

  const envoyes = await envoyerAuPersonnel(generates);
  await audit.log({
    action: 'SITE_ACCESS_ROTATED',
    newValues: {
      username: generates.username,
      prochaineRotation: generates.nextRotationAt,
      emailsEnvoyes: envoyes,
    },
  });
  logger.info('Identifiants d’accès au site renouvelés', {
    username: generates.username,
    prochaineRotation: formaterDate(generates.nextRotationAt),
    emailsEnvoyes: envoyes,
  });
  return {
    username: generates.username,
    prochaineRotation: generates.nextRotationAt,
    emailsEnvoyes: envoyes,
  };
}

/** Appelé au démarrage et périodiquement : ratele une rotation manquée. */
async function verifierEtRenouvelerSiDu() {
  try {
    return await renouveler({ force: false });
  } catch (err) {
    logger.error('Vérification de rotation de l’accès au site impossible', { message: err.message });
    return null;
  }
}

/** Vérifie les identifiants Basic avec protection anti-force-brute. */
async function verifier({ username, password, req }) {
  const row = await initialiserSiBesoin();
  const decision = await brute.check({ req, action: 'SITE_ACCESS', accountKey: ACCOUNT_KEY });
  // Le défi CAPTCHA n'est pas affichable dans une fenêtre Basic : on garde
  // le blocage IP/global et les délais croissants.
  if (decision.delayMs > 0) await brute.sleep(decision.delayMs);

  const usernameOk = timingSafeEqual(username, row.username);
  const passwordOk = await bcrypt.compare(String(password || ''), row.password_hash);
  if (!usernameOk || !passwordOk) {
    await brute.recordFailure({ req, action: 'SITE_ACCESS', accountKey: ACCOUNT_KEY, password });
    await audit.log({ action: 'SITE_ACCESS_FAILED', ipAddress: req?.ip });
    return false;
  }
  await brute.recordSuccess({ accountKey: ACCOUNT_KEY });
  return { gateSecret: row.gate_secret };
}

function etat() {
  return initialiserSiBesoin().then((row) => ({
    username: row.username,
    rotatedAt: row.rotated_at,
    nextRotationAt: row.next_rotation_at,
  }));
}

module.exports = {
  initialiserSiBesoin,
  renouveler,
  verifierEtRenouvelerSiDu,
  verifier,
  etat,
  prochainLundi,
};

// =====================================================================
// Tests de sécurité de l'authentification :
//  - barrière Basic avant la page de login + renouvellement lundi + e-mail
//  - révocation réelle côté serveur (déconnexion, rotation, changement MDP)
//  - cookie de session HttpOnly / SameSite / sans date d'expiration / Secure
//  - expiration serveur : inactivité 15 min, maximum 8 h
//  - force brute par IP, par compte toutes IP, globale, password spraying
//  - X-Forwarded-For falsifié sans proxy de confiance
//  - politiques de mots de passe, messages génériques, activité suspecte
// =====================================================================
process.env.TEST_DB_NAME = 'school_vie_security_test_db_004774';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  creerBase, supprimerBase, app, query, request, resetBruteForce, resetSiteAccess,
} = require('./setup');
const logger = require('../src/utils/logger');
const siteAccess = require('../src/services/siteAccessService');

let agent;
const state = { gateCookie: '' };

/** Requête avec le cookie de barrière (simule le navigateur après la fenêtre Basic). */
function r(method, url) {
  const req = agent[method](url);
  return state.gateCookie ? req.set('Cookie', state.gateCookie) : req;
}

function basic(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

/** Lit les identifiants tels qu'affichés dans le mail dry-run du personnel. */
function lireIdentifiantsDuMail() {
  const lignes = logger.recent(200).filter((l) => l.includes("Nom d'utilisateur") && l.includes('Mot de passe'));
  assert.ok(lignes.length > 0, 'un mail contenant les identifiants doit avoir été émis');
  const match = /Nom d'utilisateur\s+(\S+)\s+Mot de passe\s+(\S+)/.exec(lignes[lignes.length - 1]);
  assert.ok(match, `identifiants introuvables dans le mail : ${lignes[lignes.length - 1]}`);
  return { username: match[1], password: match[2] };
}

/** Connecte un compte et renvoie { token, refresh, cookie, sid }. */
async function connecter(identifier, password, ip = '198.51.100.10') {
  const res = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', ip)
    .send({ identifier, password });
  assert.equal(res.status, 200, `login ${identifier} : ${JSON.stringify(res.body)}`);
  const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('school_vie_session='));
  const sid = JSON.parse(Buffer.from(res.body.accessToken.split('.')[1], 'base64url').toString()).sid;
  return { token: res.body.accessToken, refresh: res.body.refreshToken, cookie, sid, body: res.body };
}

/** Prépare un compte non-admin avec mot de passe à jour. */
async function creerUtilisateurActif(role, email, ip = '198.51.100.11') {
  const res = await r('post', '/api/directeur/utilisateurs')
    .set('Authorization', `Bearer ${state.directeurToken}`)
    .set('X-Forwarded-For', ip)
    .send({ role, nom: 'Test', prenom: 'User', email });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const mdp = res.body.motDePasseTemporaire;
  const login = await connecter(email, mdp, ip);
  const change = await r('post', '/api/auth/change-password')
    .set('Authorization', `Bearer ${login.token}`)
    .set('X-Forwarded-For', ip)
    .send({ currentPassword: mdp, newPassword: 'MotDePasseFort2026!' });
  assert.equal(change.status, 200, JSON.stringify(change.body));
  const cookie = (change.headers['set-cookie'] || []).find((c) => c.startsWith('school_vie_session='));
  return {
    email,
    token: change.body.accessToken,
    refresh: change.body.refreshToken,
    cookie,
    sid: JSON.parse(Buffer.from(change.body.accessToken.split('.')[1], 'base64url').toString()).sid,
  };
}

before(async () => {
  await creerBase();
  // Au moins un membre du personnel avec e-mail avant la première
  // initialisation de la barrière (pour recevoir les identifiants).
  const bcrypt = require('bcrypt');
  await query(
    "INSERT INTO users (role, nom, prenom, email, password_hash, must_change_password, is_active) VALUES ('DIRECTEUR','DirSec','Test','dir-sec@test.local',?,0,1)",
    [await bcrypt.hash('DirecteurSecurite2026!', 10)]
  );
  agent = request(app({ siteAccessEnabled: true }));
  await resetSiteAccess();
  await resetBruteForce();
});

after(async () => {
  await supprimerBase();
  try { await require('../src/config/db').end(); } catch (_e) { /* ignore */ }
});

beforeEach(async () => {
  await resetBruteForce();
});

/* ===== BARRIÈRE BASIC AVANT LA PAGE DE LOGIN ===== */

test('barrière Basic : fenêtre du navigateur avant même la page de login', async () => {
  const accueil = await agent.get('/');
  assert.equal(accueil.status, 401);
  assert.match(accueil.headers['www-authenticate'] || '', /^Basic realm="/);

  const login = await agent.post('/api/auth/login').send({ identifier: 'x', password: 'y' });
  assert.equal(login.status, 401);
  assert.match(login.headers['www-authenticate'] || '', /^Basic realm="/);

  // Le healthcheck reste accessible (Docker / Render).
  const health = await agent.get('/api/health');
  assert.equal(health.status, 200);
});

test('barrière Basic : mauvais identifiants refusés, bons identifiants → cookie et accès sans nouvelle fenêtre', async () => {
  await agent.get('/'); // initialise les identifiants + envoi au personnel
  const identifiants = lireIdentifiantsDuMail();
  const row = await query('SELECT * FROM site_access WHERE id = 1');
  assert.equal(row[0][0].username, identifiants.username);

  const mauvais = await agent.get('/').set('Authorization', basic(identifiants.username, 'mauvais-mdp'));
  assert.equal(mauvais.status, 401);
  assert.match(mauvais.headers['www-authenticate'] || '', /^Basic realm="/);

  const ok = await agent.get('/api/auth/captcha').set('Authorization', basic(identifiants.username, identifiants.password));
  assert.equal(ok.status, 200);
  const gateCookie = (ok.headers['set-cookie'] || []).find((c) => c.startsWith('school_vie_gate='));
  assert.ok(gateCookie, 'un cookie de barrière doit être émis');
  assert.match(gateCookie, /HttpOnly/i);
  assert.match(gateCookie, /SameSite=Lax/i);
  assert.doesNotMatch(gateCookie, /Max-Age=|Expires=/i);

  state.gateCookie = gateCookie.split(';')[0];
  // Connexion + dashboard avec Bearer JWT : aucune nouvelle fenêtre Basic.
  const ping = await r('get', '/api/health');
  assert.equal(ping.status, 200);
});

/* ===== PRÉPARATION DES COMPTES ===== */

test('préparation : admin + directeur + personnel avec e-mails', async () => {
  const login = await r('post', '/api/auth/login')
    .send({ identifier: 'admin@test.local', password: process.env.ADMIN_PASSWORD });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const change = await r('post', '/api/auth/change-password')
    .set('Authorization', `Bearer ${login.body.accessToken}`)
    .send({ currentPassword: process.env.ADMIN_PASSWORD, newPassword: 'AdminSecurite2026!' });
  assert.equal(change.status, 200);
  state.adminToken = change.body.accessToken;
  state.adminRefresh = change.body.refreshToken;

  const loginDir = await connecter('dir-sec@test.local', 'DirecteurSecurite2026!', '198.51.100.5');
  state.directeurToken = loginDir.token;

  // Personnel supplémentaire (destinataires des e-mails hebdomadaires).
  await creerUtilisateurActif('SECRETAIRE', 'sec-sec@test.local');
  await creerUtilisateurActif('COMPTABLE', 'comp-sec@test.local');
  await creerUtilisateurActif('PROFESSEUR', 'prof-sec@test.local');
});

test('renouvellement du lundi : nouveaux identifiants envoyés au personnel, anciens refusés', async () => {
  const avant = await query('SELECT * FROM site_access WHERE id = 1');
  const anciens = lireIdentifiantsDuMail();

  // Simule un lundi dépassé (serveur réveillé après la rotation manquée).
  await query('UPDATE site_access SET next_rotation_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = 1');
  const rotation = await siteAccess.verifierEtRenouvelerSiDu();
  assert.ok(rotation, 'la rotation du lundi doit avoir lieu');

  const apres = await query('SELECT * FROM site_access WHERE id = 1');
  assert.notEqual(apres[0][0].username, avant[0][0].username);
  assert.notEqual(apres[0][0].password_hash, avant[0][0].password_hash);
  assert.notEqual(apres[0][0].gate_secret, avant[0][0].gate_secret);

  const [auditRows] = await query("SELECT action FROM audit_logs WHERE action = 'SITE_ACCESS_ROTATED'");
  assert.ok(auditRows.length >= 1);

  // Les e-mails du personnel ont bien reçu les nouveaux identifiants.
  const logs = logger.recent(200).join('\n');
  for (const email of ['admin@test.local', 'dir-sec@test.local', 'sec-sec@test.local', 'comp-sec@test.local', 'prof-sec@test.local']) {
    assert.ok(logs.includes(`À: ${email}`), `e-mail envoyé à ${email}`);
  }
  const nouveaux = lireIdentifiantsDuMail();
  assert.notEqual(nouveaux.username, anciens.username);

  // Anciens identifiants Basic et ancien cookie de barrière sont refusés.
  const vieuxBasic = await agent.get('/').set('Authorization', basic(anciens.username, anciens.password));
  assert.equal(vieuxBasic.status, 401);
  const vieuxCookie = await r('get', '/api/auth/captcha').set('Cookie', 'school_vie_gate=' + avant[0][0].gate_secret);
  assert.equal(vieuxCookie.status, 401);
  assert.match(vieuxCookie.headers['www-authenticate'] || '', /^Basic realm="/);

  // Nouveaux identifiants → fenêtre franchie et cookie renouvelé.
  const ok = await agent.get('/api/auth/captcha').set('Authorization', basic(nouveaux.username, nouveaux.password));
  assert.equal(ok.status, 200);
  state.gateCookie = (ok.headers['set-cookie'] || []).find((c) => c.startsWith('school_vie_gate=')).split(';')[0];
});

test('force brute sur la barrière Basic : 5 échecs → 6e tentative bloquée', async () => {
  const ip = '203.0.113.150';
  const row = await query('SELECT username FROM site_access WHERE id = 1');
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await agent.get('/')
      .set('X-Forwarded-For', ip)
      .set('Authorization', basic(row[0][0].username, `mauvais-${i}`));
    assert.equal(res.status, 401);
  }
  const sixieme = await agent.get('/')
    .set('X-Forwarded-For', ip)
    .set('Authorization', basic(row[0][0].username, 'encore-mauvais'));
  assert.equal(sixieme.status, 429);
  assert.equal(sixieme.body.code, 'IP_BLOCKED');
});

test('rotation manuelle réservée à l’administrateur', async () => {
  const avant = await query('SELECT username FROM site_access WHERE id = 1');
  const refus = await r('post', '/api/admin/site-access/rotate')
    .set('Authorization', `Bearer ${state.directeurToken}`);
  assert.equal(refus.status, 403);

  const ok = await r('post', '/api/admin/site-access/rotate')
    .set('Authorization', `Bearer ${state.adminToken}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.rotated, true);
  const apres = await query('SELECT username FROM site_access WHERE id = 1');
  assert.notEqual(apres[0][0].username, avant[0][0].username);
  const nouveaux = lireIdentifiantsDuMail();
  const gate = await agent.get('/api/auth/captcha').set('Authorization', basic(nouveaux.username, nouveaux.password));
  assert.equal(gate.status, 200);
  state.gateCookie = (gate.headers['set-cookie'] || []).find((c) => c.startsWith('school_vie_gate=')).split(';')[0];
});

/* ===== COOKIE ET SESSIONS ===== */

test('cookie de session : HttpOnly, SameSite=Lax, sans Max-Age ni Expires ; Secure en production', async () => {
  const u = await creerUtilisateurActif('PROFESSEUR', 'cookie@test.local', '198.51.100.19');
  const res = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', '198.51.100.20')
    .send({ identifier: u.email, password: 'MotDePasseFort2026!' });
  assert.equal(res.status, 200);
  assert.ok(res.body.accessToken, 'une session doit être ouverte');
  const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('school_vie_session='));
  assert.ok(cookie, 'un cookie de session doit être émis');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.doesNotMatch(cookie, /Max-Age=/i);
  assert.doesNotMatch(cookie, /Expires=/i);
  assert.doesNotMatch(cookie, /Secure/i); // développement HTTP local

  // En production (HTTPS), Secure est exigé.
  const ancien = process.env.COOKIE_SECURE;
  process.env.COOKIE_SECURE = 'true';
  delete require.cache[require.resolve('../src/config/env')];
  delete require.cache[require.resolve('../src/services/sessionService')];
  const opts = require('../src/services/sessionService').cookieOptions();
  assert.equal(opts.secure, true);
  assert.equal(opts.httpOnly, true);
  assert.equal(opts.sameSite, 'lax');
  assert.equal(opts.maxAge, undefined);
  assert.equal(opts.expires, undefined);
  if (ancien === undefined) delete process.env.COOKIE_SECURE; else process.env.COOKIE_SECURE = ancien;
  delete require.cache[require.resolve('../src/config/env')];
  delete require.cache[require.resolve('../src/services/sessionService')];
});

/* ===== DÉCONNEXION / RÉVOCATION ===== */

test('déconnexion : ancien cookie, ancien jeton et ancien refresh sont refusés', async () => {
  const u = await creerUtilisateurActif('PROFESSEUR', 'logout@test.local', '198.51.100.30');
  const pingAvant = await r('get', '/api/profile')
    .set('Authorization', `Bearer ${u.token}`)
    .set('Cookie', `${state.gateCookie}; ${u.cookie.split(';')[0]}`);
  assert.equal(pingAvant.status, 200);

  const logout = await r('post', '/api/auth/logout')
    .set('Authorization', `Bearer ${u.token}`)
    .set('Cookie', `${state.gateCookie}; ${u.cookie.split(';')[0]}`)
    .send({ refreshToken: u.refresh });
  assert.equal(logout.status, 200);
  assert.ok(logout.body.sessionsRevoked >= 1);
  assert.match((logout.headers['set-cookie'] || []).join(';'), /school_vie_session=;/);

  // Le cookie ET le Bearer sont envoyés : la session révoquée est refusée.
  const apresToken = await r('get', '/api/profile')
    .set('Authorization', `Bearer ${u.token}`)
    .set('Cookie', `${state.gateCookie}; ${u.cookie.split(';')[0]}`);
  assert.equal(apresToken.status, 401);
  assert.equal(apresToken.body.code, 'SESSION_REVOKED');

  const apresRefresh = await r('post', '/api/auth/refresh').send({ refreshToken: u.refresh });
  assert.equal(apresRefresh.status, 401);

  // Un ancien jeton ne donne plus accès aux fichiers uploadés.
  const upload = await r('get', '/uploads/photo/inexistant.jpg?token=' + encodeURIComponent(u.token));
  assert.equal(upload.status, 401);
});

test('déconnexion sans refreshToken : le cookie seul révoque la session serveur', async () => {
  const u = await creerUtilisateurActif('PROFESSEUR', 'logout-cookie@test.local', '198.51.100.31');
  const logout = await r('post', '/api/auth/logout')
    .set('Cookie', `${state.gateCookie}; ${u.cookie.split(';')[0]}`)
    .send({});
  assert.equal(logout.status, 200);
  assert.ok(logout.body.sessionsRevoked >= 1);
  const apres = await r('get', '/api/profile')
    .set('Authorization', `Bearer ${u.token}`)
    .set('Cookie', `${state.gateCookie}; ${u.cookie.split(';')[0]}`);
  assert.equal(apres.status, 401);
  const refresh = await r('post', '/api/auth/refresh').send({ refreshToken: u.refresh });
  assert.equal(refresh.status, 401);
});

test('réutilisation d’un refresh token roté → révocation de toute la session', async () => {
  const u = await creerUtilisateurActif('PROFESSEUR', 'reuse@test.local', '198.51.100.32');
  const rotation = await r('post', '/api/auth/refresh').send({ refreshToken: u.refresh });
  assert.equal(rotation.status, 200);
  assert.notEqual(rotation.body.refreshToken, u.refresh);

  const rejeu = await r('post', '/api/auth/refresh').send({ refreshToken: u.refresh });
  assert.equal(rejeu.status, 401);
  const nouveau = await r('post', '/api/auth/refresh').send({ refreshToken: rotation.body.refreshToken });
  assert.equal(nouveau.status, 401, 'la session entière doit être révoquée');
});

test('changement de mot de passe révoque toutes les sessions de l’utilisateur', async () => {
  const u = await creerUtilisateurActif('PROFESSEUR', 'all-sessions@test.local', '198.51.100.33');
  const seconde = await connecter('all-sessions@test.local', 'MotDePasseFort2026!', '198.51.100.34');
  assert.notEqual(seconde.sid, u.sid, 'chaque connexion crée un nouvel identifiant de session');

  const change = await r('post', '/api/auth/change-password')
    .set('Authorization', `Bearer ${u.token}`)
    .set('X-Forwarded-For', '198.51.100.33')
    .send({ currentPassword: 'MotDePasseFort2026!', newPassword: 'AutreMotDePasse2026!' });
  assert.equal(change.status, 200, JSON.stringify(change.body));

  for (const ancien of [u, seconde]) {
    const res = await r('get', '/api/profile')
      .set('Authorization', `Bearer ${ancien.token}`)
      .set('X-Forwarded-For', '198.51.100.33');
    assert.equal(res.status, 401, 'toute ancienne session doit être révoquée');
    const ref = await r('post', '/api/auth/refresh').send({ refreshToken: ancien.refresh });
    assert.equal(ref.status, 401);
  }
});

test('mot de passe courant ou divulgué refusé au changement', async () => {
  const u = await creerUtilisateurActif('PROFESSEUR', 'weak-pwd@test.local', '198.51.100.35');
  const res = await r('post', '/api/auth/change-password')
    .set('Authorization', `Bearer ${u.token}`)
    .send({ currentPassword: 'MotDePasseFort2026!', newPassword: 'Password123!' });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'WEAK_PASSWORD');
});

/* ===== EXPIRATION CÔTÉ SERVEUR ===== */

test('expiration : 15 min d’inactivité → jeton et refresh refusés', async () => {
  const u = await creerUtilisateurActif('PROFESSEUR', 'inactivite@test.local', '198.51.100.40');
  await query(
    `UPDATE sessions SET last_activity_at = DATE_SUB(NOW(), INTERVAL 16 MINUTE),
                         inactivity_expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE)
      WHERE id = ?`,
    [u.sid]
  );
  const res = await r('get', '/api/profile').set('Authorization', `Bearer ${u.token}`);
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'SESSION_REVOKED');
  const ref = await r('post', '/api/auth/refresh').send({ refreshToken: u.refresh });
  assert.equal(ref.status, 401);
});

test('expiration : 8 h maximum même avec activité continue → jeton et refresh refusés', async () => {
  const u = await creerUtilisateurActif('PROFESSEUR', 'absolu@test.local', '198.51.100.41');
  await query(
    `UPDATE sessions SET created_at = DATE_SUB(NOW(), INTERVAL 9 HOUR),
                         absolute_expires_at = DATE_SUB(NOW(), INTERVAL 1 HOUR),
                         last_activity_at = NOW(),
                         inactivity_expires_at = DATE_ADD(NOW(), INTERVAL 15 MINUTE)
      WHERE id = ?`,
    [u.sid]
  );
  const res = await r('get', '/api/profile').set('Authorization', `Bearer ${u.token}`);
  assert.equal(res.status, 401);
  const ref = await r('post', '/api/auth/refresh').send({ refreshToken: u.refresh });
  assert.equal(ref.status, 401);
});

/* ===== FORCE BRUTE ===== */

test('IP : 5 échecs → 6e tentative bloquée 15 min, même avec le bon mot de passe', async () => {
  const ip = '203.0.113.10';
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await r('post', '/api/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ identifier: 'admin@test.local', password: `mauvais-${i}` });
    assert.equal(res.status, 401);
  }
  const sixieme = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', ip)
    .send({ identifier: 'admin@test.local', password: 'AdminSecurite2026!' });
  assert.equal(sixieme.status, 429);
  assert.equal(sixieme.body.code, 'IP_BLOCKED');
  assert.ok(Number(sixieme.headers['retry-after']) > 0);
  const [[bloc]] = await query("SELECT reason FROM auth_blocks WHERE scope = 'IP' AND block_key = ?", [ip]);
  assert.equal(bloc.reason, 'IP_FAILED_LOGINS');
});

test('Compte toutes IP : 5 échecs depuis 5 IP → CAPTCHA + délai, sans blocage définitif', async () => {
  const ips = ['203.0.113.20', '203.0.113.21', '203.0.113.22', '203.0.113.23', '203.0.113.24'];
  for (const ip of ips) {
    // eslint-disable-next-line no-await-in-loop
    const res = await r('post', '/api/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ identifier: 'admin@test.local', password: 'mauvais-toutes-ip' });
    assert.equal(res.status, 401);
  }
  const [[user]] = await query("SELECT locked_until FROM users WHERE email = 'admin@test.local'");
  assert.equal(user.locked_until, null, 'aucun verrouillage définitif du compte');

  const challenge = await r('get', '/api/auth/captcha');
  assert.equal(challenge.status, 200);
  const [, a, b] = /(\d+) \+ (\d+)/.exec(challenge.body.question);

  const sansCaptcha = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.25')
    .send({ identifier: 'admin@test.local', password: 'AdminSecurite2026!' });
  assert.equal(sansCaptcha.status, 428);
  assert.equal(sansCaptcha.body.code, 'CAPTCHA_REQUIRED');

  const mauvaisCaptcha = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.25')
    .send({
      identifier: 'admin@test.local', password: 'AdminSecurite2026!',
      captchaId: challenge.body.captchaId, captchaAnswer: '999',
    });
  assert.equal(mauvaisCaptcha.status, 428);

  const bonCaptcha = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.25')
    .send({
      identifier: 'admin@test.local', password: 'AdminSecurite2026!',
      captchaId: challenge.body.captchaId, captchaAnswer: String(Number(a) + Number(b)),
    });
  assert.equal(bonCaptcha.status, 200, JSON.stringify(bonCaptcha.body));
  assert.ok(bonCaptcha.body.accessToken);
});

test('X-Forwarded-For falsifié sans proxy de confiance ne contourne rien', async () => {
  const appSansProxy = app({ trustProxy: '' }); // TRUSTED_PROXIES vide → trust proxy = false
  const client = request(appSansProxy);
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await client.post('/api/auth/login')
      .set('Cookie', state.gateCookie)
      .set('X-Forwarded-For', `198.51.100.${100 + i}`)
      .send({ identifier: 'admin@test.local', password: `mauvais-xff-${i}` });
    assert.equal(res.status, 401);
  }
  const sixieme = await client.post('/api/auth/login')
    .set('Cookie', state.gateCookie)
    .set('X-Forwarded-For', '198.51.100.199')
    .send({ identifier: 'admin@test.local', password: 'AdminSecurite2026!' });
  assert.equal(sixieme.status, 429);
  assert.equal(sixieme.body.code, 'IP_BLOCKED');
  app({ trustProxy: '127.0.0.1,::1,::ffff:127.0.0.1' });
});

test('password spraying : même mot de passe sur 5 comptes → alerte + CAPTCHA global', async () => {
  for (let i = 1; i <= 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await r('post', '/api/auth/login')
      .set('X-Forwarded-For', `203.0.113.${50 + i}`)
      .send({ identifier: `inexistant${i}@test.local`, password: 'SprayCommun2026!' });
    assert.equal(res.status, 401);
  }
  const [alertes] = await query("SELECT reason FROM auth_alerts WHERE reason = 'PASSWORD_SPRAY'");
  assert.ok(alertes.length >= 1, 'une alerte PASSWORD_SPRAY doit être enregistrée');
  const [[bloc]] = await query("SELECT reason FROM auth_blocks WHERE scope = 'GLOBAL' AND block_key = 'CAPTCHA'");
  assert.equal(bloc.reason, 'PASSWORD_SPRAY');
  const [[auditAlert]] = await query("SELECT action FROM audit_logs WHERE action = 'BRUTE_FORCE_ALERT' ORDER BY id DESC LIMIT 1");
  assert.equal(auditAlert.action, 'BRUTE_FORCE_ALERT');
});

test('limite globale : pic anormal → alerte ; dépassement du seuil → blocage global', async () => {
  for (let i = 0; i < 30; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await r('post', '/api/auth/login')
      .set('X-Forwarded-For', `203.0.113.${(i % 25) + 100}`)
      .send({ identifier: `surge${i % 20}@test.local`, password: `mauvais-${i}` });
  }
  let [alertes] = await query("SELECT reason FROM auth_alerts WHERE reason IN ('GLOBAL_LIMIT','GLOBAL_SURGE')");
  assert.ok(alertes.length >= 1, 'une alerte de pic anormal doit être enregistrée');

  for (let i = 30; i < 100; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await query(
      'INSERT INTO auth_rate_events (event_type, ip_address, account_key, created_at) VALUES (?, ?, ?, NOW())',
      ['LOGIN', `203.0.113.${(i % 90) + 100}`, `ident:surge${i}@test.local`]
    );
  }
  const bloc = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.250')
    .send({ identifier: 'admin@test.local', password: 'AdminSecurite2026!' });
  assert.equal(bloc.status, 429);
  assert.equal(bloc.body.code, 'GLOBAL_RATE_LIMITED');
  [alertes] = await query("SELECT reason FROM auth_alerts WHERE reason = 'GLOBAL_LIMIT'");
  assert.ok(alertes.length >= 1);
});

test('mêmes règles appliquées à forgot-password, reset-password et création de compte', async () => {
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await r('post', '/api/auth/forgot-password')
      .set('X-Forwarded-For', '203.0.113.200')
      .send({ identifier: 'absent@test.local' });
    assert.equal(res.status, 200);
    assert.equal(res.body.message, 'Si un compte correspond, un e-mail de réinitialisation vient d’être envoyé.');
  }
  const sixiemeForgot = await r('post', '/api/auth/forgot-password')
    .set('X-Forwarded-For', '203.0.113.200')
    .send({ identifier: 'absent@test.local' });
  assert.equal(sixiemeForgot.status, 429);

  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await r('post', '/api/auth/reset-password')
      .set('X-Forwarded-For', '203.0.113.201')
      .send({ token: `jeton-invalide-${i}-abcdef`, newPassword: 'MotDePasseFort2026!' });
    assert.equal(res.status, 400);
  }
  const sixiemeReset = await r('post', '/api/auth/reset-password')
    .set('X-Forwarded-For', '203.0.113.201')
    .send({ token: 'jeton-invalide-abcdef-xyz', newPassword: 'MotDePasseFort2026!' });
  assert.equal(sixiemeReset.status, 429);

  await resetBruteForce();
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await r('post', '/api/admin/directeurs')
      .set('Authorization', `Bearer ${state.adminToken}`)
      .set('X-Forwarded-For', '203.0.113.203')
      .send({ role: 'ADMIN', nom: ' X', prenom: 'Y', email: `nope${i}@test.local` });
    assert.equal(res.status, 400);
  }
  const sixiemeCreate = await r('post', '/api/admin/directeurs')
    .set('Authorization', `Bearer ${state.adminToken}`)
    .set('X-Forwarded-For', '203.0.113.203')
    .send({ role: 'DIRECTEUR', nom: 'X', prenom: 'Y', email: 'nope-final@test.local' });
  assert.equal(sixiemeCreate.status, 429);
});

/* ===== MESSAGES ET JOURNALISATION ===== */

test('messages identiques : e-mail existant ou non (login et forgot-password)', async () => {
  const a = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.210')
    .send({ identifier: 'admin@test.local', password: 'pas-le-bon' });
  const b = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.210')
    .send({ identifier: 'inconnu@test.local', password: 'pas-le-bon' });
  assert.equal(a.body.message, b.body.message);
  assert.equal(a.body.code, b.body.code);

  const c = await r('post', '/api/auth/forgot-password')
    .set('X-Forwarded-For', '203.0.113.211')
    .send({ identifier: 'admin@test.local' });
  const d = await r('post', '/api/auth/forgot-password')
    .set('X-Forwarded-For', '203.0.113.211')
    .send({ identifier: 'inconnu@test.local' });
  assert.equal(c.body.message, d.body.message);
});

test('journalisation : LOGIN_FAILED et SUSPICIOUS_LOGIN en cas de nouvelle IP', async () => {
  const login = await r('post', '/api/auth/login')
    .set('X-Forwarded-For', '203.0.113.220')
    .send({ identifier: 'admin@test.local', password: 'AdminSecurite2026!' });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const [logs] = await query("SELECT action FROM audit_logs WHERE action = 'SUSPICIOUS_LOGIN' ORDER BY id DESC LIMIT 3");
  assert.ok(logs.length >= 1, 'une activité suspecte doit être journalisée');
  const [echecs] = await query("SELECT action FROM audit_logs WHERE action = 'LOGIN_FAILED'");
  assert.ok(echecs.length >= 1);
});

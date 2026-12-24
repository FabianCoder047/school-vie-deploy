// =====================================================================
// Audit de sécurité / pentest interne — results affichés dans le dashboard
// Admin (onglet « Sécurité »).
//
// Les constats sont volontairement factuels : chaque entrée indique la
// gravité, la preuve observée et la remédiation. Les vérifications de
// configuration (JWT, UID, HTTPS, CORS, comptes) sont faites à la demande ;
// les vulnérabilités de dépendances proviennent de `npm audit` exécuté
// pendant l'audit, et les tests HTTP ont été menés sur l'instance déployée.
// =====================================================================
const env = require('../config/env');
const pool = require('../config/db');

const GRAVITES = ['CRITIQUE', 'ELEVE', 'MOYEN', 'FAIBLE', 'INFO'];

const constat = (id, titre, gravite, categorie, description, preuve, recommandation, statut = 'OUVERT') => ({
  id, titre, gravite, categorie, description, preuve, recommandation, statut,
});

/** Vérifications dynamiques (sans jamais exposer de secret). */
async function verificationsDynamiques(req) {
  // En-tête x-forwarded-proto pris en compte uniquement si un proxy de
  // confiance est configuré ; sinon on se fie à req.secure.
  const protocole = (env.trustedProxies && req?.get?.('x-forwarded-proto'))
    ? String(req.get('x-forwarded-proto')).split(',')[0].trim()
    : (req?.secure ? 'https' : 'http');
  let adminsSansRotation = 0;
  try {
    const [[r]] = await pool.query(
      "SELECT COUNT(*) AS n FROM users WHERE role = 'ADMIN' AND must_change_password = 0 AND is_active = 1"
    );
    adminsSansRotation = Number(r?.n || 0);
  } catch { /* base momentanément indisponible */ }

  return {
    node: process.version,
    environnement: env.nodeEnv,
    uidConteneur: typeof process.getuid === 'function' ? process.getuid() : null,
    https: protocole === 'https',
    origineCors: env.clientUrl,
    longueurSecretAcces: String(process.env.JWT_ACCESS_SECRET || '').length,
    longueurSecretRefresh: String(process.env.JWT_REFRESH_SECRET || '').length,
    adminsSansRotation,
  };
}

function construireConstats(v) {
  const liste = [
    // ---------- Dépendances (npm audit) ----------
    constat(
      'DEP-01', 'node-tar : création/écriture de fichiers arbitraire (hardlink traversal)',
      'CRITIQUE', 'Dépendances',
      'Une dépendance transitive (`tar`, via `@mapbox/node-pre-gyp` / `bcrypt`) est affectée par une faille critique permettant la création ou l’écrasement de fichiers hors du répertoire visé lors de l’extraction d’une archive.',
      'npm audit : 0 vulnérabilité — passage à bcrypt 6 (plus de `@mapbox/node-pre-gyp` ni `tar`).',
      'Dépendance supprimée ; aucune action restante.'
      , 'CORRIGE'
    ),
    constat(
      'DEP-02', 'Nodemailer : envoi vers un domaine non intentionnel',
      'ELEVE', 'Dépendances',
      'Une interprétation conflictuelle des adresses peut conduire à l’envoi d’un e-mail vers un domaine différent de celui attendu (fuite possible de liens de réinitialisation).',
      'npm audit : 0 vulnérabilité — nodemailer 10.6.2 installé, API createTransport/sendMail vérifiée.',
      'Mise à jour appliquée et testée.'
      , 'CORRIGE'
    ),
    constat(
      'DEP-03', 'Zod : épuisement mémoire sur Collections contraintes surdimensionnées',
      'ELEVE', 'Dépendances',
      'La validation de tableaux très volumineux peut consommer toute la mémoire du processus (DoS). Plusieurs endpoints acceptent des tableaux (`notes`, `records`).',
      'npm audit : 0 vulnérabilité — zod 4.6.7 installé ; 77 tests serveur passés.',
      'Mise à jour appliquée et testée.'
      , 'CORRIGE'
    ),
    constat(
      'DEP-04', 'Vite : traversal de chemin dans les `.map` des dépendances optimisées',
      'ELEVE', 'Dépendances',
      'Le serveur de développement Vite peut exposer des fichiers hors périmètre. Impact surtout en développement / build, mais l’image de production embarque le front construit avec cet outil.',
      'npm audit (client) : 0 vulnérabilité — Vite 8.4.0, overrides workbox-build 7.3.0 / terser 1.0.2 / serialize-javascript 7.1.4 ; build PWA OK.',
      'Mises à jour appliquées et build vérifié.'
      , 'CORRIGE'
    ),
    constat(
      'DEP-05', 'React Router : redirection ouverte via backslash',
      'MOYEN', 'Dépendances',
      'Un `Link`/`useNavigate` contenant une barre oblique inversée peut provoquer une redirection externe non voulue.',
      'npm audit (client) : 0 vulnérabilité — react-router-dom 7.18.7 installé, build vérifié.',
      'Mise à jour appliquée.'
      , 'CORRIGE'
    ),

    // ---------- Application ----------
    constat(
      'APP-01', 'Fichiers uploadés servis sans authentification',
      'ELEVE', 'Contrôle d’accès',
      'Le dossier `/data/uploads` est monté publiquement via `express.static` sur `/uploads`. Toute personne connaissant ou devinant un nom de fichier peut lire une photo d’élève, une signature, un cachet ou un justificatif PDF, sans être connectée.',
      'server/src/app.js : middleware JWT sur /uploads — /logo/ reste public, les autres fichiers exigent un token ; urlUpload() ajoute le token en query. Test : fichier sans token → 401.',
      'Protection appliquée ; le logo reste public pour l’écran de connexion.'
      , 'CORRIGE'
    ),
    constat(
      'APP-02', 'Politique de CSP désactivée sur l’application servie',
      'MOYEN', 'Configuration',
      'Helmet est activé mais `contentSecurityPolicy: false`. Comme la SPA est servie par le même Express, les pages HTML n’ont aucune CSP : aucune mitigation répondant aux injections XSS.',
      'server/src/app.js : helmet CSP active (default-src self, script-src self, object-src none, frame-ancestors none, style-src self unsafe-inline).',
      'CSP appliquée à la SPA servie par Express.'
      , 'CORRIGE'
    ),
    constat(
      'APP-03', 'Processus applicatif exécuté en root dans le conteneur',
      'MOYEN', 'Déploiement',
      'Le Dockerfile ne déclare pas d’utilisateur non privilégié : l’API Node tourne avec UID 0. Une élévation de privilège via une faille applicative donnerait un accès root au conteneur.',
      'Dockerfile : l’API est lancée via `gosu node node src/server.js` (UID 1000) ; seul l’entrypoint reste root pour démarrer mysqld (UID mysql).',
      'Utilisateur non privilégié appliqué à l’API.'
      , 'CORRIGE'
    ),
    constat(
      'APP-04', 'Verrouillage de compte exploitable en déni de service',
      'MOYEN', 'Authentification',
      'Après 5 échecs, le compte est verrouillé 30 minutes. N’importe qui connaissant l’e-mail d’un utilisateur peut le verrouiller intentionnellement.',
      'server/src/services/bruteForceService.js : compteurs MySQL persistants ; blocage IP 15 min après 5 échecs ; CAPTCHA + délais croissants par compte sans verrouillage définitif ; détection password spraying et alerte.',
      'Mitigation appliquée : protection résistante aux changements d’IP et sans déni de service sur un compte.'
      , 'CORRIGE'
    ),
    constat(
      'APP-05', 'Mot de passe : aucun caractère spécial exigé',
      'MOYEN', 'Authentification',
      'La politique impose minuscule, majuscule et chiffre, mais pas de caractère spécial. Elle autorise aussi des mots de passe prévisibles du type `School2026`.',
      'Serveur et clients (ProfilPage, ChangePasswordPage) : regex `[^A-Za-z0-9]` ajoutée.',
      'Politique renforcée appliquée.'
      , 'CORRIGE'
    ),
    constat(
      'APP-06', 'Comptes administrateurs sans rotation obligatoire',
      v.adminsSansRotation > 0 ? 'MOYEN' : 'INFO', 'Comptes',
      `Contrôle demandé : ${v.adminsSansRotation} compte(s) ADMIN actif(s) avec \`must_change_password = 0\`. Les mots de passe initiaux restent valables indéfiniment ; s’ils sont divulgués, aucun mécanisme ne force leur renouvellement.`,
      `Requête : SELECT COUNT(*) FROM users WHERE role='ADMIN' AND must_change_password=0 AND is_active=1 → ${v.adminsSansRotation}.`,
      'Risque accepté pour ce test. Planifier une rotation manuelle périodique et réactiver le changement obligatoire en production.',
      v.adminsSansRotation > 0 ? 'RISQUE_ACCEPTE' : 'CORRIGE'
    ),
    constat(
      'APP-07', 'Données métier non persistantes sur le plan Free',
      'MOYEN', 'Disponibilité / Intégrité',
      'Sans disque persistant, `/data` est recréé à chaque réveil : la base est restaurée depuis le snapshot de l’image. Les élèves, notes, paiements et uploads créés après le déploiement disparaissent.',
      'docker-entrypoint.sh — `tar -xf /opt/db-initial.tar -C /data` au démarrage ; Render Free sans disque.',
      'Risque accepté sur Render Free ; migration future vers un VPS (annoncée par l’administrateur) permettra un disque persistant.'
    ),
    constat(
      'APP-08', 'Limitation de débit_auth relativement permissive',
      'FAIBLE', 'Authentification',
      'Bouclier mémoire complémentaire : 30 tentatives / 15 min par IP sur `/api/auth/*` et 600 requêtes / 15 min globalement ; les compteurs persistants sont dans `auth_rate_events` / `auth_blocks`.',
      'server/src/middlewares/rateLimit.js — authLimiter.limit = 30, globalLimiter.limit = 600 ; TRUSTED_PROXIES contrôle X-Forwarded-For.',
      'Limite réduite et vérifiée.'
      , 'CORRIGE'
    ),

    constat(
      'APP-09', 'Sessions serveur et barrière d’accès au site hebdomadaire',
      'INFO', 'Authentification',
      'Le cookie de session (HttpOnly, SameSite=Lax, Secure en HTTPS, sans date d’expiration) est adossé à une session MySQL : inactivité 15 min, maximum 8 h, révocation réelle à la déconnexion et sur changement de mot de passe. Avant la page de login, le navigateur exige les identifiants Basic du personnel, renouvelés chaque lundi et envoyés par e-mail.',
      'server/src/services/sessionService.js, siteAccessService.js, tests/security-auth.test.js.',
      'Conserver TRUSTED_PROXIES à jour lors de tout changement de reverse proxy ; renseigner TURNSTILE_SECRET en production.'
      , 'CORRIGE'
    ),

    // ---------- Contrôles positifs ----------
    constat(
      'OK-01', 'Injection SQL : requêtes préparées', 'INFO', 'Données',
      'Toutes les requêtes métier utilisent des placeholders `?`. Le test avec `identifier = \' OR 1=1 --` sur `/api/auth/login` a renvoyé 401 `INVALID_CREDENTIALS`.',
      'mysql2/promise + placeholders ; test HTTP exécuté sur https://school-vie.onrender.com.',
      'Conserver l’usage exclusif des requêtes préparées ; interdire l’interpolation de données utilisateur dans les identifiants SQL.',
      'CORRIGE'
    ),
    constat(
      'OK-02', 'Séparation des rôles et authentification', 'INFO', 'Contrôle d’accès',
      'Les routes Admin, Directeur, Secrétaire, Comptable, Professeur et Parent sont protégées. Un token ADMIN sur `/api/directeur/*` renvoie 403, une requête sans token sur `/api/admin/*` renvoie 401.',
      'server/src/app.js — `authorizeRoles(...)` sur chaque routeur ; tests HTTP en ligne.',
      'Maintenir les garde-fous et ajouter des tests automatisés de non-régression sur les roles.',
      'CORRIGE'
    ),
    constat(
      'OK-03', 'Jetons de rafraîchissement hachés', 'INFO', 'Authentification',
      'Seul le hash SHA-256 des refresh tokens est stocké en base ; la révocation invalide toutes les sessions de l’utilisateur.',
      'server/src/repositories/refreshTokenRepository.js — `token_hash`, `revoked_at`.',
      'Conserver ce modèle et prolonger la rotation des tokens.',
      'CORRIGE'
    ),
    constat(
      'OK-04', 'HTTPS, HSTS et en-têtes de sécurité présents', 'INFO', 'Réseau',
      v.https
        ? 'L’instance répond en HTTPS avec `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` et `Referrer-Policy: no-referrer`.'
        : 'Connexion interne en HTTP derrière le reverse proxy (HTTPS assuré par la plateforme).',
      'curl -D sur https://school-vie.onrender.com/api/health ; helmet actif dans app.js.',
      'HSTS conservé ; CSP activée (voir APP-02).',
      'CORRIGE'
    ),
    constat(
      'OK-05', 'CORS restrictif', 'INFO', 'Réseau',
      `L’origine autorisée est limitée à ${v.origineCors} ; les cookies ne sont pas utilisés (Bearer token). Un preflight depuis une origine inconnue ne renvoie pas d’en-tête autorisant l’accès.`,
      'server/src/app.js — `cors({ origin: env.clientUrl, credentials: false })` ; test OPTIONS avec `Origin: https://evil.example`.',
      'Ne jamais passer l’origine à `*` ; documenter la variable CLIENT_URL.',
      'CORRIGE'
    ),
    constat(
      'OK-06', 'Secrets JWT de longueur suffisante', v.longueurSecretAcces >= 32 && v.longueurSecretRefresh >= 32 ? 'INFO' : 'CRITIQUE',
      'Secrets',
      v.longueurSecretAcces >= 32 && v.longueurSecretRefresh >= 32
        ? 'Les deux secrets JWT font au moins 32 caractères (valeur jamais exposée par l’API).'
        : 'Un des secrets JWT est trop court : il doit être régénéré immédiatement.',
      `Longueurs : access=${v.longueurSecretAcces}, refresh=${v.longueurSecretRefresh}.`,
      'Générer des secrets aléatoires d’au moins 32 octets (`openssl rand -hex 32`) et les stocker dans le gestionnaire de secrets.',
      v.longueurSecretAcces >= 32 && v.longueurSecretRefresh >= 32 ? 'CORRIGE' : 'OUVERT'
    ),
    constat(
      'OK-07', 'Validation des entrées et des fichiers', 'INFO', 'Données',
      'Les schémas Zod valident la majorité des corps de requêtes (dont caractère spécial) ; les uploads sont limités à 2 Mo (images) / 5 Mo (justificatifs), à une liste MIME blanche, avec noms aléatoires.',
      'server/src/validators/*, server/src/middlewares/upload.js.',
      'Étendre `.max()` aux tableaux (voir DEP-03) et vérifier le contenu réel des fichiers (magic bytes), pas seulement le MIME déclaré.',
      'CORRIGE'
    ),
    constat(
      'OK-08', 'Journal d’audit', 'INFO', 'Traçabilité',
      'Les connexions, échecs, changements de mot de passe, créations/suppressions et sauvegardes sont journalisés dans `audit_logs` avec l’IP et l’utilisateur.',
      'server/src/repositories/auditRepository.js ; page Admin → Journal d’activités.',
      'Conserver les logs et prévoir une rétention/sauvegarde externalisée.',
      'CORRIGE'
    ),
  ];

  return liste;
}

async function rapport(req) {
  const v = await verificationsDynamiques(req);
  const constats = construireConstats(v);
  const resume = { total: constats.length };
  for (const g of GRAVITES) resume[g.toLowerCase()] = constats.filter((c) => c.gravite === g).length;
  resume.ouverts = constats.filter((c) => c.statut === 'OUVERT').length;
  resume.corriges = constats.filter((c) => c.statut === 'CORRIGE').length;
  return {
    genereLe: new Date().toISOString(),
    portee: 'API Express + SPA React + MySQL 8 (instance school-vie sur Render)',
    methodes: ['Revue de code', 'npm audit (server + client)', 'Tests HTTP non destructifs', 'Tests de contrôle d’accès et d’injection'],
    environnement: v,
    resume,
    constats,
  };
}

module.exports = { rapport };

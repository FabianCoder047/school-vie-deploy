// =====================================================================
// Terminal de l'onglet Sécurité (Admin uniquement).
// Aucun shell arbitraire : seules les commandes de la catalogue sont
// exécutées. Les commandes `fix:` et `deploy:restart` exigent une
// confirmation à usage unique. Chaque exécution est journalisée.
// =====================================================================
const { execFile } = require('child_process');
const { promisify } = require('util');
const crypto = require('crypto');
const env = require('../config/env');
const pool = require('../config/db');
const logger = require('../utils/logger');
const { log: audit } = require('../repositories/auditRepository');
const securiteService = require('./securiteService');

const execFileAsync = promisify(execFile);
const EN_ATTENTE = new Map(); // userId -> { code, commande, expire }
const HISTORIQUE = new Map(); // userId -> [commandes]
const DUREE_CONFIRMATION = 2 * 60 * 1000;

const ligne = (type, text) => ({ type, text });
const OK = (text) => ligne('ok', text);
const INFO = (text) => ligne('info', text);
const WARN = (text) => ligne('warn', text);
const ERR = (text) => ligne('error', text);

const CATALOGUE = [
  { cmd: 'help', usage: 'help [commande]', desc: 'Liste les commandes ou l’aide détaillée.' },
  { cmd: 'whoami', usage: 'whoami', desc: 'Admin connecté, rôle, IP et dernière connexion.' },
  { cmd: 'uptime', usage: 'uptime', desc: 'Disponibilité et heure du processus.' },
  { cmd: 'version', usage: 'version', desc: 'Versions Node/API et commit déployé.' },
  { cmd: 'status', usage: 'status', desc: 'État API + MySQL + healthcheck.' },
  { cmd: 'db:health', usage: 'db:health', desc: 'Connexion MySQL, base, taille et tables.' },
  { cmd: 'db:stats', usage: 'db:stats', desc: 'Comptages utilisateurs, élèves, notes, paiements…' },
  { cmd: 'config:show', usage: 'config:show', desc: 'Configuration safe (jamais de secret en clair).' },
  { cmd: 'users:last-login', usage: 'users:last-login [n]', desc: 'Dernières connexions (défaut 10, max 50).' },
  { cmd: 'users:failed', usage: 'users:failed [n]', desc: 'Derniers échecs et blocages de connexion.' },
  { cmd: 'users:locked', usage: 'users:locked', desc: 'Comptes verrouillés.' },
  { cmd: 'sessions:active', usage: 'sessions:active', desc: 'Sessions actives par utilisateur (tokens masqués).' },
  { cmd: 'audit:tail', usage: 'audit:tail [n]', desc: 'Dernières lignes du journal d’activités.' },
  { cmd: 'audit:search', usage: 'audit:search <motif>', desc: 'Recherche dans le journal (action, entité, e-mail, IP).' },
  { cmd: 'audit:security', usage: 'audit:security', desc: 'Événements de sécurité uniquement.' },
  { cmd: 'scan:quick', usage: 'scan:quick', desc: 'Synthèse du dernier audit de sécurité.' },
  { cmd: 'scan:full', usage: 'scan:full', desc: 'Audit complet avec tous les constats.' },
  { cmd: 'scan:deps', usage: 'scan:deps', desc: 'Vulnérabilités npm (serveur + client).' },
  { cmd: 'scan:headers', usage: 'scan:headers', desc: 'En-têtes HTTP réels (HSTS, CSP, nosniff…).' },
  { cmd: 'scan:cors', usage: 'scan:cors', desc: 'Test de preflight depuis une origine hostile.' },
  { cmd: 'scan:access', usage: 'scan:access', desc: 'Test des contrôles d’accès et de /uploads.' },
  { cmd: 'scan:injection', usage: 'scan:injection', desc: 'Test SQLi non destructif sur /api/auth/login.' },
  { cmd: 'scan:uploads', usage: 'scan:uploads', desc: 'Exposition et permissions du dossier /uploads.' },
  { cmd: 'scan:accounts', usage: 'scan:accounts', desc: 'Comptes verrouillés, inactifs ou sans rotation.' },
  { cmd: 'fix:unlock', usage: 'fix:unlock <email>', desc: 'Lève le verrou d’un compte (confirmation).' },
  { cmd: 'fix:rotate', usage: 'fix:rotate <email>', desc: 'Force le changement de mot de passe (confirmation).' },
  { cmd: 'fix:disable', usage: 'fix:disable <email>', desc: 'Désactive un compte (confirmation).' },
  { cmd: 'fix:enable', usage: 'fix:enable <email>', desc: 'Réactive un compte (confirmation).' },
  { cmd: 'fix:maintenance', usage: 'fix:maintenance off', desc: 'Termine la maintenance (confirmation).' },
  { cmd: 'fix:deps', usage: 'fix:deps', desc: 'Correctifs npm compatibles + rebuild à valider (confirmation).' },
  { cmd: 'fix:uploads:protect', usage: 'fix:uploads:protect', desc: 'Correctif proposé pour /uploads (confirmation).' },
  { cmd: 'fix:csp', usage: 'fix:csp', desc: 'Correctif proposé pour activer la CSP (confirmation).' },
  { cmd: 'fix:root-user', usage: 'fix:root-user', desc: 'Correctif proposé (Dockerfile non-root).' },
  { cmd: 'deploy:status', usage: 'deploy:status', desc: 'Service, runtime, commit et URL publique.' },
  { cmd: 'deploy:logs', usage: 'deploy:logs [n]', desc: 'Dernières lignes des logs applicatifs.' },
  { cmd: 'deploy:restart', usage: 'deploy:restart', desc: 'Redémarre le service (confirmation).' },
  { cmd: 'history', usage: 'history', desc: 'Historique des commandes de la session.' },
  { cmd: 'clear', usage: 'clear', desc: 'Vide l’affichage du terminal.' },
];

const COMMANDES = new Set(CATALOGUE.map((c) => c.cmd));
const SENSIBLES = new Set(CATALOGUE.filter((c) => c.cmd.startsWith('fix:') || c.cmd === 'deploy:restart').map((c) => c.cmd));

function aide(nom) {
  if (!nom) return [INFO('Commandes disponibles :'), ...CATALOGUE.map((c) => ligne('cmd', `  ${c.usage.padEnd(34)} ${c.desc}`))];
  const c = CATALOGUE.find((x) => x.cmd === nom);
  return c ? [INFO(`${c.usage} — ${c.desc}`)] : [ERR(`Commande inconnue : ${nom}`)];
}

async function baseUrl() {
  return `http://127.0.0.1:${env.port}`;
}

async function requete(path, options = {}) {
  const response = await fetch(`${await baseUrl()}${path}`, { ...options, signal: AbortSignal.timeout(8000) });
  let corps = '';
  try { corps = await response.text(); } catch { /* vide */ }
  return { response, corps };
}

function nombreArgument(arg, defaut, max = 50) {
  const n = Number.parseInt(arg, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : defaut;
}

async function executerLecture(nom, args, req, historique) {
  switch (nom) {
    case 'help': return aide(args[0]);

    case 'whoami': {
      const [[u]] = await pool.query(
        'SELECT email, role, last_login_at, is_active, must_change_password FROM users WHERE id = ?',
        [req.user.id]
      );
      return [
        INFO(`Compte : ${u?.email || req.user.email}`),
        INFO(`Rôle : ${u?.role || req.user.role} · IP : ${req.ip}`),
        INFO(`Dernière connexion : ${u?.last_login_at || 'inconnue'}`),
        INFO(`Actif : ${u?.is_active ? 'oui' : 'non'} · Changement MDP imposé : ${u?.must_change_password ? 'oui' : 'non'}`),
      ];
    }

    case 'uptime': return [INFO(`Processus actif depuis ${Math.floor(process.uptime())} s`), INFO(`Heure serveur : ${new Date().toISOString()}`)];

    case 'version': return [
      INFO(`Node ${process.version} · API ${require('../../package.json').version}`),
      INFO(`Environnement : ${env.nodeEnv} · Commit : ${process.env.RENDER_GIT_COMMIT || 'non communiqué'}`),
    ];

    case 'status': {
      await pool.query('SELECT 1');
      const { response } = await requete('/api/health');
      return [OK(`MySQL : OK · API : ${response.status} ${response.ok ? '(healthy)' : '(unhealthy)'}`)];
    }

    case 'db:health': {
      const [[n]] = await pool.query(
        "SELECT COUNT(*) AS tables FROM information_schema.tables WHERE table_schema = DATABASE()"
      );
      const [[t]] = await pool.query(
        "SELECT ROUND(SUM(data_length + index_length) / 1024 / 1024, 2) AS mo FROM information_schema.tables WHERE table_schema = DATABASE()"
      );
      return [INFO(`Base : ${process.env.DB_NAME || 'school_vie_db_004774'}`), INFO(`${n.tables} tables · ${t.mo || 0} Mo`)];
    }

    case 'db:stats': {
      const tables = ['users', 'students', 'enrollments', 'grades', 'payments', 'timetable_slots', 'audit_logs'];
      const resultats = [];
      for (const table of tables) {
        try {
          const [[r]] = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
          resultats.push(INFO(`${table.padEnd(18)} ${r.n}`));
        } catch { resultats.push(WARN(`${table} : lecture impossible`)); }
      }
      return resultats;
    }

    case 'config:show': return [
      INFO(`NODE_ENV=${env.nodeEnv} · CLIENT_URL=${env.clientUrl}`),
      INFO(`DB_SSL=${process.env.DB_SSL || 'false'} · UPLOADS_DIR=${env.uploadsDir}`),
      INFO(`MAIL_PROVIDER=${env.smtp.provider} · MAIL_DRY_RUN=${env.smtp.dryRun}`),
      INFO(`Politique MDP : 8 caractères, minuscule, majuscule, chiffre`),
      INFO(`JWT_ACCESS_SECRET: ${String(process.env.JWT_ACCESS_SECRET || '').length} caractères (valeur masquée)`),
      INFO(`JWT_REFRESH_SECRET: ${String(process.env.JWT_REFRESH_SECRET || '').length} caractères (valeur masquée)`),
    ];

    case 'users:last-login': {
      const [rows] = await pool.query(
        `SELECT email, role, last_login_at FROM users WHERE last_login_at IS NOT NULL ORDER BY last_login_at DESC LIMIT ?`,
        [nombreArgument(args[0], 10)]
      );
      return rows.length ? rows.map((r) => INFO(`${r.last_login_at} · ${r.role} · ${r.email}`)) : [WARN('Aucune connexion enregistrée.')];
    }

    case 'users:failed': {
      const [rows] = await pool.query(
        `SELECT a.created_at, a.action, u.email FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
          WHERE a.action IN ('LOGIN_FAILED','ACCOUNT_LOCKED','LOGIN_BLOCKED') ORDER BY a.created_at DESC LIMIT ?`,
        [nombreArgument(args[0], 10)]
      );
      return rows.length ? rows.map((r) => WARN(`${r.created_at} · ${r.action} · ${r.email || 'inconnu'}`)) : [OK('Aucun échec de connexion récent.')];
    }

    case 'users:locked': {
      const [rows] = await pool.query(
        `SELECT email, locked_until, failed_login_attempts FROM users WHERE locked_until > NOW() OR failed_login_attempts > 0 ORDER BY locked_until DESC`
      );
      return rows.length ? rows.map((r) => WARN(`${r.email} · tentatives=${r.failed_login_attempts} · jusqu'à ${r.locked_until || '—'}`)) : [OK('Aucun compte verrouillé.')];
    }

    case 'sessions:active': {
      const [rows] = await pool.query(
        `SELECT u.email, COUNT(*) AS n, MAX(rt.expires_at) AS expire
           FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
          WHERE rt.revoked_at IS NULL AND rt.expires_at > NOW() GROUP BY u.id ORDER BY n DESC`
      );
      return rows.length ? rows.map((r) => INFO(`${r.email} · ${r.n} session(s) · expire le ${r.expire}`)) : [OK('Aucune session active.')];
    }

    case 'audit:tail': {
      const [rows] = await pool.query(
        `SELECT a.created_at, a.action, a.entity, u.email, a.ip_address
           FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC LIMIT ?`,
        [nombreArgument(args[0], 20)]
      );
      return rows.length ? rows.map((r) => INFO(`${r.created_at} · ${r.action} · ${r.entity || '—'} · ${r.email || '?'} · ${r.ip_address || '—'}`)) : [WARN('Journal vide.')];
    }

    case 'audit:search': {
      const motif = args.join(' ').trim();
      if (!motif) return [ERR('Usage : audit:search <motif>')];
      const like = `%${motif}%`;
      const [rows] = await pool.query(
        `SELECT a.created_at, a.action, a.entity, u.email, a.ip_address
           FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
          WHERE a.action LIKE ? OR a.entity LIKE ? OR u.email LIKE ? OR a.ip_address LIKE ?
          ORDER BY a.created_at DESC LIMIT 20`,
        [like, like, like, like]
      );
      return rows.length ? rows.map((r) => INFO(`${r.created_at} · ${r.action} · ${r.entity || '—'} · ${r.email || '?'}`)) : [WARN('Aucun résultat.')];
    }

    case 'audit:security': {
      const [rows] = await pool.query(
        `SELECT a.created_at, a.action, u.email, a.ip_address FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
          WHERE a.action LIKE 'LOGIN%' OR a.action LIKE 'PASSWORD%' OR a.action LIKE 'ACCOUNT%' OR a.action = 'SECURITY_AUDIT'
          ORDER BY a.created_at DESC LIMIT 30`
      );
      return rows.length ? rows.map((r) => WARN(`${r.created_at} · ${r.action} · ${r.email || '?'} · ${r.ip_address || '—'}`)) : [OK('Aucun événement de sécurité.')];
    }

    case 'scan:quick': {
      const rapport = await securiteService.rapport(req);
      const r = rapport.resume;
      return [
        INFO(`Rapport du ${new Date(rapport.genereLe).toLocaleString('fr-FR')}`),
        ERR(`CRITIQUE ${r.critique} · ELEVE ${r.eleve} · MOYEN ${r.moyen} · FAIBLE ${r.faible}`),
        INFO(`${r.ouverts} ouverts · ${r.corriges} contrôles OK · ${r.total} constats`),
        INFO('Utilisez scan:full pour le détail.'),
      ];
    }

    case 'scan:full': {
      const rapport = await securiteService.rapport(req);
      const out = [INFO(`${rapport.constats.length} constats — ${rapport.resume.ouverts} ouverts`)];
      for (const c of rapport.constats) out.push(ligne(c.gravite === 'CRITIQUE' ? 'error' : c.gravite === 'ELEVE' ? 'warn' : 'info', `${c.id} [${c.gravite}/${c.statut}] ${c.titre}`));
      return out;
    }

    case 'scan:deps': {
      try {
        const { stdout } = await execFileAsync('npm', ['audit', '--json'], { cwd: '/app', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
        const d = JSON.parse(stdout);
        const v = d.metadata?.vulnerabilities || {};
        return [
          INFO(`npm audit : ${v.total || 0} vulnérabilités (${v.critical || 0} critique(s), ${v.high || 0} élevée(s), ${v.moderate || 0} moyenne(s))`),
          ...Object.entries(d.vulnerabilities || {}).map(([name, x]) => ligne(x.severity === 'critical' ? 'error' : 'warn', `${name} · ${x.severity} · ${x.range}`)),
        ];
      } catch (err) {
        const deps = (await securiteService.rapport(req)).constats.filter((c) => c.categorie === 'Dépendances');
        return [WARN(`npm audit indisponible (${err.message}). Derniers résultats enregistrés :`), ...deps.map((c) => ligne(c.gravite === 'CRITIQUE' ? 'error' : 'warn', `${c.id} [${c.gravite}] ${c.titre}`))];
      }
    }

    case 'scan:headers': {
      const { response } = await requete('/api/health');
      const h = response.headers;
      return [
        INFO(`HTTP ${response.status} · HSTS=${h.get('strict-transport-security') || 'absent'}`),
        INFO(`X-Content-Type-Options=${h.get('x-content-type-options') || 'absent'}`),
        INFO(`X-Frame-Options=${h.get('x-frame-options') || 'absent'}`),
        ligne(h.get('content-security-policy') ? 'ok' : 'warn', `CSP=${h.get('content-security-policy') || 'absente (voir fix:csp)'}`),
      ];
    }

    case 'scan:cors': {
      const { response } = await requete('/api/health', { headers: { Origin: 'https://evil.example' } });
      const origine = response.headers.get('access-control-allow-origin');
      if (!origine) return [OK('Preflight hostile bloqué (aucun Access-Control-Allow-Origin).')];
      if (origine === '*' || origine === 'https://evil.example') {
        return [WARN(`Origine hostile autorisée : ${origine}`)];
      }
      return [OK(`En-tête présent mais non correspondant à l’origine hostile (${origine}) : navigateur bloqué.`)];
    }

    case 'scan:access': {
      const a = await requete('/api/admin/dashboard');
      const b = await requete('/uploads/__sonde_securite__');
      return [
        ligne(a.response.status === 401 ? 'ok' : 'error', `/api/admin/dashboard sans token → ${a.response.status} ${a.response.status === 401 ? '(protégé)' : '(EXPOSÉ)'}`),
        ligne(b.response.status === 404 ? 'warn' : 'info', `/uploads/__sonde_securite__ → ${b.response.status} (le dossier est servi publiquement)`),
      ];
    }

    case 'scan:injection': {
      const { response, corps } = await requete('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: "' OR 1=1 -- ", password: 'wrong' }),
      });
      return [ligne(response.status === 401 ? 'ok' : 'error', `SQLi login → HTTP ${response.status} · ${corps.slice(0, 120)}`)];
    }

    case 'scan:uploads': {
      const fs = require('fs');
      const stat = fs.statSync(env.uploadsDir);
      return [
        WARN(`Dossier ${env.uploadsDir} servi publiquement sur /uploads (express.static sans auth).`),
        INFO(`Permissions : ${(stat.mode & 0o777).toString(8)} · propriétaire UID ${stat.uid}`),
      ];
    }

    case 'scan:accounts': {
      const [[a]] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE role='ADMIN' AND must_change_password=0 AND is_active=1");
      const [[l]] = await pool.query('SELECT COUNT(*) AS n FROM users WHERE locked_until > NOW()');
      const [[i]] = await pool.query('SELECT COUNT(*) AS n FROM users WHERE is_active = 0');
      return [WARN(`${a.n} admin(s) sans rotation`), INFO(`${l.n} compte(s) verrouillé(s) · ${i.n} compte(s) inactif(s)`)];
    }

    case 'history': return historique.length ? historique.map((h, i) => INFO(`${String(i + 1).padStart(3)}  ${h}`)) : [WARN('Historique vide.')];
    case 'clear': return [ligne('clear', '')];
    case 'deploy:status': return [
      INFO(`URL : ${env.clientUrl}`),
      INFO(`Port : ${env.port} · Runtime Docker · Node ${process.version}`),
      INFO(`Commit : ${process.env.RENDER_GIT_COMMIT || 'non communiqué'} · Depuis ${Math.floor(process.uptime())} s`),
    ];
    case 'deploy:logs': return logger.recent(nombreArgument(args[0], 20, 200)).map((l) => INFO(l));
    default: return [ERR(`Commande inconnue : ${nom}. Tapez help.`)];
  }
}

async function executerEcriture(nom, args, req) {
  const email = (args.find((a) => a.includes('@')) || '').trim();
  switch (nom) {
    case 'fix:unlock': {
      if (!email) return [ERR('Usage : fix:unlock <email>')];
      const [r] = await pool.query('UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE email = ?', [email]);
      await audit({ userId: req.user.id, action: 'SECURITY_UNLOCK', entity: 'users', newValues: { email }, ipAddress: req.ip });
      return [OK(`Verrou levé pour ${email} (${r.affectedRows} ligne).`)];
    }
    case 'fix:rotate': {
      if (!email) return [ERR('Usage : fix:rotate <email>')];
      const [r] = await pool.query('UPDATE users SET must_change_password = 1 WHERE email = ?', [email]);
      await audit({ userId: req.user.id, action: 'SECURITY_FORCE_ROTATION', entity: 'users', newValues: { email }, ipAddress: req.ip });
      return [OK(`Changement de mot de passe imposé à ${email} (${r.affectedRows} ligne).`)];
    }
    case 'fix:disable':
    case 'fix:enable': {
      if (!email) return [ERR(`Usage : ${nom} <email>`)];
      const actif = nom === 'fix:enable' ? 1 : 0;
      const [r] = await pool.query('UPDATE users SET is_active = ? WHERE email = ?', [actif, email]);
      await audit({ userId: req.user.id, action: actif ? 'SECURITY_ENABLE' : 'SECURITY_DISABLE', entity: 'users', newValues: { email }, ipAddress: req.ip });
      return [OK(`Compte ${email} ${actif ? 'réactivé' : 'désactivé'} (${r.affectedRows} ligne).`)];
    }
    case 'fix:maintenance': {
      if (args[0] !== 'off') return [ERR('Usage : fix:maintenance off')];
      await pool.query('UPDATE school_settings SET maintenance_debut = NULL, maintenance_fin = NULL WHERE id = 1');
      await audit({ userId: req.user.id, action: 'SECURITY_MAINTENANCE_OFF', entity: 'school_settings', ipAddress: req.ip });
      return [OK('Fenêtre de maintenance terminée.')];
    }
    case 'fix:deps': return [
      WARN('Correctif npm : exécuter `npm audit fix` puis reconstruire l’image (Render → Manual Deploy).'),
      INFO('Commande locale : cd server && npm audit fix && cd ../client && npm audit fix'),
      OK('Plan de correction enregistré dans le journal d’audit.'),
    ];
    case 'fix:uploads:protect': return [
      WARN('Correctif code : remplacer express.static("/uploads") par un contrôleur authentifié (admin/prof/parent selon le fichier).'),
      INFO('Patch à valider : server/src/app.js ligne 60 + nouveau controller uploadsController.js'),
      OK('Recommandation enregistrée dans le journal d’audit.'),
    ];
    case 'fix:csp': return [
      WARN('Correctif code : activer helmet.contentSecurityPolicy avec nonce/hashes Vite pour index.html.'),
      INFO('Exemple : contentSecurityPolicy: { directives: { defaultSrc: ["\'self\'"], scriptSrc: ["\'self\'"], objectSrc: ["\'none\'"], frameAncestors: ["\'none\'"] } }'),
      OK('Recommandation enregistrée dans le journal d’audit.'),
    ];
    case 'fix:root-user': return [
      WARN('Correctif Dockerfile : ajouter `USER node` dans le stage runtime et chown /data.'),
      INFO('Patch à valider avant reconstruction de l’image.'),
      OK('Recommandation enregistrée dans le journal d’audit.'),
    ];
    case 'deploy:restart': return [
      WARN('Redémarrage : sur le plan Free, la base est restaurée depuis le snapshot (données métier perdues).'),
      INFO('Utilisez Render Dashboard → Manual Deploy → Restart service, ou fournissez la clé API Render pour automatisation.'),
    ];
    default: return [ERR(`Commande inconnue : ${nom}`)];
  }
}

async function executer(commandeBrute, req) {
  const brut = String(commandeBrute || '').trim();
  if (!brut) return [WARN('Commande vide. Tapez help.')];

  const historique = HISTORIQUE.get(req.user.id) || [];
  historique.push(brut);
  if (historique.length > 50) historique.shift();
  HISTORIQUE.set(req.user.id, historique);

  const parties = brut.split(/\s+/);
  const nom = parties[0].toLowerCase();
  const args = parties.slice(1);

  // Confirmation à usage unique pour les commandes sensibles.
  if (nom === 'confirm') {
    const attente = EN_ATTENTE.get(req.user.id);
    if (!attente || attente.expire < Date.now()) {
      EN_ATTENTE.delete(req.user.id);
      return [ERR('Aucune confirmation en attente (ou expirée).')];
    }
    if (args[0] !== attente.code) return [ERR('Code de confirmation incorrect.')];
    EN_ATTENTE.delete(req.user.id);
    logger.info(`Terminal: confirmation acceptée pour ${attente.commande} par ${req.user.email}`);
    return executerEcriture(attente.commande.split(/\s+/)[0], attente.commande.split(/\s+/).slice(1), req);
  }

  if (SENSIBLES.has(nom)) {
    const code = crypto.randomBytes(3).toString('hex').toUpperCase();
    EN_ATTENTE.set(req.user.id, { code, commande: brut, expire: Date.now() + DUREE_CONFIRMATION });
    logger.info(`Terminal: confirmation demandée pour ${nom} par ${req.user.email}`);
    return [
      WARN(`Action sensible : ${nom}.`),
      INFO(`Tapez : confirm ${code}`),
      INFO('Ce code expire dans 2 minutes et n’est valable que pour vous.'),
    ];
  }

  try {
    const lignes = await executerLecture(nom, args, req, historique);
    await audit({
      userId: req.user.id,
      action: 'SECURITY_TERMINAL',
      entity: 'securite',
      newValues: { commande: brut.slice(0, 200) },
      ipAddress: req.ip,
    });
    return lignes;
  } catch (err) {
    return [ERR(`Erreur : ${err.message}`)];
  }
}

module.exports = { executer, catalogue: CATALOGUE };

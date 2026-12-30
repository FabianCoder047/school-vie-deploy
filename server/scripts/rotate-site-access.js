// Rotation manuelle des identifiants de la barrière d'accès au site
// (envoi immédiat par e-mail au personnel + administrateurs).
// Usage dans le conteneur : node scripts/rotate-site-access.js
const env = require('../src/config/env');
const siteAccess = require('../src/services/siteAccessService');
const pool = require('../src/config/db');

(async () => {
  if (!env.siteAccess.enabled) {
    console.log('Barrière d’accès au site désactivée (SITE_ACCESS_ENABLED=false).');
    return;
  }
  const resultat = await siteAccess.renouveler({ force: true });
  console.log('Rotation effectuée :', resultat);
  if (env.smtp.dryRun) {
    console.log('ATTENTION : MAIL_DRY_RUN=true → identifiants affichés dans les logs, aucun e-mail envoyé.');
  }
})().catch((err) => {
  console.error('Échec de la rotation :', err.message);
  process.exitCode = 1;
}).finally(async () => {
  await pool.end();
});

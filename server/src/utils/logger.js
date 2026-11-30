// =====================================================================
// Logger minimal (niveaux info / warn / error) — évite de dépendre
// d'une librairie lourde ; format horodaté, une ligne par événement.
// Ne JAMAIS journaliser de mot de passe ni de hash.
// Un tampon circulaire permet au terminal Sécurité d'afficher les
// derniers logs applicatifs (`deploy:logs`).
// =====================================================================
const TAILLE_TAMPON = 200;
const tampon = [];

function ecrire(level, consoleFn, message, meta) {
  const ligne = format(level, message, meta);
  tampon.push(ligne);
  if (tampon.length > TAILLE_TAMPON) tampon.shift();
  consoleFn(ligne);
}

function format(level, message, meta) {
  const base = `[${new Date().toISOString()}] ${level.toUpperCase()} ${message}`;
  return meta ? `${base} ${typeof meta === 'string' ? meta : JSON.stringify(meta)}` : base;
}

module.exports = {
  info: (message, meta) => ecrire('info', console.log, message, meta),
  warn: (message, meta) => ecrire('warn', console.warn, message, meta),
  error: (message, meta) => ecrire('error', console.error, message, meta),
  recent: (n = 20) => tampon.slice(-Math.max(1, Math.min(n, TAILLE_TAMPON))),
};

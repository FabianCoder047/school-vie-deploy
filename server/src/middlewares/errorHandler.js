// Gestionnaire d'erreurs central : ApiError → status/message ;
// erreur inconnue → 500 générique (détail uniquement côté logs).
const logger = require('../utils/logger');
const { ApiError } = require('../utils/ApiError');

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  if (err instanceof ApiError || err.isOperational) {
    const body = { message: err.message };
    if (err.code) body.code = err.code;
    if (err.errors) body.errors = err.errors;
    if (err.captcha) body.captcha = err.captcha;
    if (err.retryAfter) {
      res.set('Retry-After', String(Math.max(1, Math.ceil(err.retryAfter))));
      body.retryAfterSeconds = Math.max(1, Math.ceil(err.retryAfter));
    }
    return res.status(err.status || 500).json(body);
  }
  // Contrainte d'unicité MySQL (1062) : un doublon est un conflit métier,
  // jamais une erreur interne. Les services les plus fréquents fournissent
  // un message spécifique ; ce filet couvre tous les autres (matricule,
  // numéro de reçu, période, note, séance d'appel, frais, tuteur…).
  if (err?.code === 'ER_DUP_ENTRY') {
    logger.warn('Conflit de doublon', { message: err.message, path: req?.path });
    return res.status(409).json({
      message: 'Une ressource avec ces informations existe déjà.',
      code: 'DOUBLON_DONNEES',
    });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Requête trop volumineuse.' });
  }
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({ message: 'Corps de requête JSON invalide.' });
  }
  logger.error('Erreur non gérée', { message: err?.message, stack: err?.stack, path: req?.path });
  return res.status(500).json({ message: 'Une erreur interne est survenue.' });
}

function notFoundHandler(req, res) {
  res.status(404).json({ message: 'Route introuvable.' });
}

module.exports = { errorHandler, notFoundHandler };

// Limitation de débit : globale + renforcée sur l'authentification.
const rateLimit = require('express-rate-limit');

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Trop de requêtes. Réessayez dans quelques minutes.' },
});

// Bouclier L7 en mémoire (complémentaire, non persistant) : la protection
// durable contre la force brute vit dans MySQL (services/bruteForceService).
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Trop de tentatives. Réessayez dans quelques minutes.' },
});

const sensitiveAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Trop de tentatives sur cette action. Réessayez plus tard.' },
});

module.exports = { globalLimiter, authLimiter, sensitiveAuthLimiter };

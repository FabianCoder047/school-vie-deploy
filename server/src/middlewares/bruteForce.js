// Middleware de protection anti-force-brute pour les routes d'authentification.
// Vérifie les blocages persistants, le CAPTCHA et les délais croissants.
const brute = require('../services/bruteForceService');

function protectionAuth({ action = 'LOGIN', accountFromBody = null, accountFromUser = false, accountFromChallenge = false } = {}) {
  return async (req, _res, next) => {
    try {
      let accountKey = null;
      if (accountFromBody) accountKey = await brute.resolveAccountKey(req.body?.[accountFromBody]);
      else if (accountFromUser && req.user) accountKey = brute.accountKeyForUser(req.user.id);
      else if (accountFromChallenge && req.body?.challengeId) {
        const { sha256 } = require('../services/sessionService');
        const challenge = await require('../repositories/bruteForceRepository').findMfaChallenge(sha256(String(req.body.challengeId)));
        if (challenge) accountKey = brute.accountKeyForUser(challenge.user_id);
      }

      const decision = await brute.check({ req, action, accountKey });
      req.bruteForce = { action, accountKey, ...decision };
      if (decision.delayMs > 0) await brute.sleep(decision.delayMs);
      if (decision.captchaRequired) await brute.verifyCaptcha(req);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Route publique de récupération d'un défi CAPTCHA local. */
async function captcha(_req, res, next) {
  try {
    res.json(await brute.issueCaptcha());
  } catch (err) { next(err); }
}

/**
 * Enchaîne protectionAuth + validation + contrôleur et enregistre toute
 * erreur applicative comme échec de création de compte (compteurs persistants).
 */
function protegerCreationCompte(action, validation, handler) {
  const protection = protectionAuth({ action, accountFromUser: true });
  const chaine = [protection, validation, handler];
  return (req, res, next) => {
    let index = 0;
    const terminerAvecErreur = (err) => brute
      .recordFailure({ req, action, accountKey: req.bruteForce?.accountKey || (req.user ? brute.accountKeyForUser(req.user.id) : null) })
      .catch(() => {})
      .finally(() => next(err));
    const suivant = (err) => {
      if (err) return terminerAvecErreur(err);
      if (index >= chaine.length) return undefined;
      const middleware = chaine[index++];
      try {
        const resultat = middleware(req, res, suivant);
        if (resultat && typeof resultat.catch === 'function') resultat.catch(terminerAvecErreur);
        return resultat;
      } catch (e) {
        return terminerAvecErreur(e);
      }
    };
    return suivant();
  };
}

module.exports = { protectionAuth, captcha, protegerCreationCompte };

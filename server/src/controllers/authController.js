// Contrôleur HTTP de l'authentification : ne fait que traduire
// requêtes/réponses (dont le cookie de session) ; la logique métier vit
// dans services/authService.
const authService = require('../services/authService');
const sessionService = require('../services/sessionService');

function envoyerSession(res, resultat) {
  if (resultat.sessionSecret) sessionService.setSessionCookie(res, resultat.sessionSecret);
  const { sessionSecret, sessionId, ...corps } = resultat;
  return res.json(corps);
}

async function login(req, res, next) {
  try {
    const { identifier, password } = req.body;
    return envoyerSession(res, await authService.login(identifier, password, req));
  } catch (err) { next(err); }
}

async function refresh(req, res, next) {
  try {
    const refreshToken = req.body?.refreshToken || null;
    res.json(await authService.refresh(refreshToken, req));
  } catch (err) { next(err); }
}

async function logout(req, res, next) {
  try {
    const refreshToken = req.body?.refreshToken || null;
    const resultat = await authService.logout(refreshToken, req);
    sessionService.clearSessionCookie(res);
    res.json(resultat);
  } catch (err) { next(err); }
}

async function me(req, res, next) {
  try {
    res.json({ user: await authService.me(req.user.id, req) });
  } catch (err) { next(err); }
}

async function changePassword(req, res, next) {
  try {
    const { currentPassword, newPassword } = req.body;
    return envoyerSession(res, await authService.changePassword(req.user.id, currentPassword, newPassword, req));
  } catch (err) { next(err); }
}

async function forgotPassword(req, res, next) {
  try {
    res.json(await authService.forgotPassword(req.body.identifier, req));
  } catch (err) { next(err); }
}

async function resetPassword(req, res, next) {
  try {
    res.json(await authService.resetPassword(req.body.token, req.body.newPassword, req));
  } catch (err) { next(err); }
}

module.exports = {
  login, refresh, logout, me, changePassword, forgotPassword, resetPassword,
};

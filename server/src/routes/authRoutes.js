// Routes d'authentification (publique : captcha / login / refresh /
// forgot / reset ; protégées : me / change-password / logout).
const express = require('express');
const authController = require('../controllers/authController');
const { authenticate } = require('../middlewares/authenticate');
const { authLimiter, sensitiveAuthLimiter } = require('../middlewares/rateLimit');
const { protectionAuth, captcha } = require('../middlewares/bruteForce');
const { validate } = require('../middlewares/validate');
const {
  loginSchema,
  refreshSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} = require('../validators/authValidators');

const router = express.Router();

router.get('/captcha', captcha);
router.post('/login', authLimiter, validate(loginSchema), protectionAuth({ action: 'LOGIN', accountFromBody: 'identifier' }), authController.login);
router.post('/refresh', authLimiter, validate(refreshSchema), authController.refresh);
router.post('/logout', authController.logout);
router.get('/me', authenticate, authController.me);
router.post('/change-password', authenticate, validate(changePasswordSchema), protectionAuth({ action: 'CHANGE_PASSWORD', accountFromUser: true }), authController.changePassword);
router.post('/forgot-password', sensitiveAuthLimiter, validate(forgotPasswordSchema), protectionAuth({ action: 'FORGOT', accountFromBody: 'identifier' }), authController.forgotPassword);
router.post('/reset-password', sensitiveAuthLimiter, validate(resetPasswordSchema), protectionAuth({ action: 'RESET' }), authController.resetPassword);

module.exports = router;

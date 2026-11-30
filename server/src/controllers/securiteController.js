// Rapport d'audit de sécurité — réservé à l'Administrateur.
const securiteService = require('../services/securiteService');
const { log: audit } = require('../repositories/auditRepository');

async function rapport(req, res, next) {
  try {
    const donnees = await securiteService.rapport(req);
    await audit({
      userId: req.user.id,
      action: 'SECURITY_AUDIT',
      entity: 'securite',
      newValues: { constats: donnees.resume.total, ouverts: donnees.resume.ouverts },
      ipAddress: req.ip,
    });
    res.json(donnees);
  } catch (err) {
    next(err);
  }
}

module.exports = { rapport };

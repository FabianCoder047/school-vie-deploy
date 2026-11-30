// Rapport d'audit de sécurité — réservé à l'Administrateur.
const securiteService = require('../services/securiteService');
const terminal = require('../services/securiteTerminalService');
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

async function executerCommande(req, res, next) {
  try {
    const lignes = await terminal.executer(req.body?.commande, req);
    res.json({ commande: req.body?.commande || '', lignes, executeLe: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
}

module.exports = { rapport, executerCommande };

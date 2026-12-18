// Point d'entrée : vérifie la connexion MySQL puis écoute.
const env = require('./config/env');
const pool = require('./config/db');
const logger = require('./utils/logger');
const app = require('./app');

const NOM_ECOLE_HISTORIQUE = "Enfants de l'Espoir";
const NOUVEAU_NOM_ECOLE = "EPL ENFANTS DE L'ESPOIR";

(async () => {
  try {
    await pool.query('SELECT 1');
    const [renommage] = await pool.query(
      'UPDATE school_settings SET nom = ? WHERE id = 1 AND nom = ?',
      [NOUVEAU_NOM_ECOLE, NOM_ECOLE_HISTORIQUE]
    );
    if (renommage.affectedRows > 0) {
      logger.info('Nom de l’établissement mis à jour.');
    }
    logger.info('Connexion à MySQL établie.');
  } catch (err) {
    logger.error('Impossible de se connecter à MySQL au démarrage.', { message: err.message });
    process.exit(1);
  }

  app.listen(env.port, () => {
    logger.info(`API EPL ENFANTS DE L'ESPOIR à l'écoute sur http://localhost:${env.port}`);
  });
})();

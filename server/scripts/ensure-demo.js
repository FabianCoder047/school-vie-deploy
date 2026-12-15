// =====================================================================
// Garantit la présence du jeu de démonstration dans une base existante,
// sans supprimer les autres comptes (notamment les comptes admin réels).
//
// Appelé par l'entrypoint Docker quand SEED_DEMO_ON_START=true.
// - si les 8 élèves DEMO-* existent déjà : ne fait rien ;
// - sinon, lance seed-demo.js puis seed-demo-showcase.js ;
// - le manifeste est conservé sur le disque persistant /data.
// =====================================================================
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const mysql = require('mysql2/promise');

const MANIFEST = process.env.DEMO_MANIFEST || path.join(__dirname, '..', '.demo-manifest.json');
process.env.DEMO_MANIFEST = MANIFEST;

function runScript(name) {
  const script = path.join(__dirname, name);
  console.log(`[demo] Exécution de ${name}…`);
  const result = spawnSync(process.execPath, [script], {
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${name} a échoué (code ${result.status}).`);
  }
}

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'school_vie_db_004774',
    ...(String(process.env.DB_SSL || 'false') === 'true' ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  let demoCount = 0;
  try {
    const [[row]] = await conn.query(
      "SELECT COUNT(*) AS n FROM students WHERE matricule LIKE 'DEMO-%'"
    );
    demoCount = Number(row.n || 0);
  } finally {
    await conn.end();
  }

  if (demoCount >= 8) {
    console.log(`[demo] Jeu de démonstration déjà présent (${demoCount} élèves DEMO-*).`);
    return;
  }

  if (fs.existsSync(MANIFEST)) {
    console.warn('[demo] Manifeste présent mais jeu incomplet : aucune réinstallation destructive ne sera faite.');
    console.warn('[demo] Pour repartir proprement : npm run demo:reset puis npm run seed:demo.');
    return;
  }

  console.log('[demo] Aucun jeu de démonstration détecté : installation…');
  runScript('seed-demo.js');
  runScript('seed-demo-showcase.js');
  console.log('[demo] Jeu de démonstration installé. Les comptes admin existants sont conservés.');
})().catch((err) => {
  console.error('[demo] Échec de la garantie du jeu de démonstration :', err.message);
  process.exitCode = 1;
});

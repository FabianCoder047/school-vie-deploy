// =====================================================================
// COMPLÉMENT DE DÉMONSTRATION — comptes Direction / Secrétariat, photos
// d'élèves, emploi du temps de CE1 A, communiqués et feu vert d'impression.
//
// À lancer APRÈS `npm run seed:demo` :
//   npm run seed:demo:plus
//
// Le script est idempotent : relancé, il ne crée pas de doublons. Toutes
// les créations sont ajoutées à .demo-manifest.json pour que
// `npm run demo:reset` puisse tout supprimer proprement.
//
// Mot de passe commun aux comptes de démonstration : Demo12345!
// =====================================================================
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');

const MANIFEST = process.env.DEMO_MANIFEST || path.join(__dirname, '..', '.demo-manifest.json');
const DEMO_PASSWORD = 'Demo12345!';
const PHOTOS_DIR = path.join(process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads'), 'photos');

const COMPTES = [
  { cle: 'directeurUserId', role: 'DIRECTEUR', nom: 'AVOUMADO', prenom: 'Hefata', email: 'directeur.demo@demo.example.tg' },
  { cle: 'secretaireUserId', role: 'SECRETAIRE', nom: 'DEMO', prenom: 'Akouvi', email: 'secretaire.demo@demo.example.tg' },
];

const ELEVES_PHOTOS = [
  { matricule: 'DEMO-0001', seed: 'Messan-Kodjo', fond: 'b6e3f4' },
  { matricule: 'DEMO-0002', seed: 'Elodie-Afi', fond: 'ffd5dc' },
  { matricule: 'DEMO-0003', seed: 'Kodjo-Junior', fond: 'c0aede' },
  { matricule: 'DEMO-0004', seed: 'Yao-Agbenyonuvo', fond: 'd1d4f9' },
  { matricule: 'DEMO-0005', seed: 'Mariam-Senou', fond: 'ffdfbf' },
  { matricule: 'DEMO-0006', seed: 'Mawuena-Elo', fond: 'b6e3f4' },
  { matricule: 'DEMO-0007', seed: 'Tsotso-Dosseh', fond: 'c0aede' },
  { matricule: 'DEMO-0008', seed: 'Laetitia-Amouzo', fond: 'ffd5dc' },
];

// Emploi du temps fictif de CE1 A (primaire : durée libre, matin 08:00–11:30,
// pause 10:00–10:20, après-midi 14:30–17:30). Aucun conflit avec les créneaux
// existants de CP1 (lundi 07:00, mercredi 09:00).
const EDT = [
  { jour: 1, debut: '08:00', fin: '08:55', matiere: 'Mathématiques' },
  { jour: 1, debut: '08:55', fin: '09:50', matiere: 'Français' },
  { jour: 1, debut: '10:20', fin: '11:15', matiere: 'Anglais' },
  { jour: 2, debut: '08:00', fin: '08:55', matiere: 'Sciences de la Vie et de la Terre (SVT)' },
  { jour: 2, debut: '08:55', fin: '09:50', matiere: 'Histoire-Géographie' },
  { jour: 2, debut: '14:30', fin: '15:25', matiere: 'Éducation physique et sportive (EPS)' },
  { jour: 3, debut: '08:00', fin: '08:55', matiere: 'Musique' },
  { jour: 3, debut: '10:20', fin: '11:15', matiere: 'Technologie' },
  { jour: 4, debut: '08:00', fin: '08:55', matiere: 'Éducation aux Droits de l’Homme et à la Citoyenneté' },
  { jour: 4, debut: '08:55', fin: '09:50', matiere: 'Arts plastiques / dessin' },
  { jour: 4, debut: '14:30', fin: '15:25', matiere: 'Mathématiques' },
  { jour: 5, debut: '08:00', fin: '08:55', matiere: 'Français' },
  { jour: 5, debut: '08:55', fin: '09:50', matiere: 'Sciences de la Vie et de la Terre (SVT)' },
];

async function telechargerPhoto({ seed, fond }) {
  const fichier = `demo-${seed.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
  const cible = path.join(PHOTOS_DIR, fichier);
  if (fs.existsSync(cible)) return fichier;
  const url = `https://api.dicebear.com/9.x/avataaars/png?seed=${encodeURIComponent(seed)}&size=512&backgroundColor=${fond}`;
  try {
    const reponse = await fetch(url);
    if (!reponse.ok) throw new Error(`HTTP ${reponse.status}`);
    const buffer = Buffer.from(await reponse.arrayBuffer());
    fs.mkdirSync(PHOTOS_DIR, { recursive: true });
    fs.writeFileSync(cible, buffer);
    return fichier;
  } catch (err) {
    console.warn(`  ⚠ photo non téléchargée pour ${seed} (${err.message})`);
    return null;
  }
}

(async () => {
  if (!fs.existsSync(MANIFEST)) {
    console.error('Aucune installation de démonstration trouvée. Lancez d’abord : npm run seed:demo');
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  manifest.created = manifest.created || {};
  const c = manifest.created;
  for (const cle of ['directeurUserId', 'secretaireUserId', 'photoFiles', 'timetableSlotIds', 'announcementIds']) {
    if (!c[cle]) c[cle] = cle === 'photoFiles' ? [] : (cle.endsWith('UserId') ? null : []);
  }
  const save = () => fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));

  const DB_NAME = process.env.DB_NAME || 'school_vie_db_004774';
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: DB_NAME,
  });

  try {
    console.log(`Base ciblée : ${DB_NAME}`);

    const [[annee]] = await conn.query('SELECT id FROM academic_years WHERE is_current = 1 LIMIT 1');
    if (!annee) throw new Error('Aucune année académique courante.');
    const [[classeCE1]] = await conn.query("SELECT id FROM classes WHERE nom = 'CE1' LIMIT 1");
    const [[alias]] = await conn.query("SELECT id FROM class_aliases WHERE class_id = ? AND nom = 'CE1 A'", [classeCE1.id]);
    if (!classeCE1 || !alias) throw new Error('CE1 / CE1 A introuvable (lancez npm run seed:demo).');
    const [[prof]] = await conn.query("SELECT id FROM users WHERE email = 'prof.demo@demo.example.tg'");
    if (!prof) throw new Error('Compte professeur de démonstration introuvable (lancez npm run seed:demo).');

    // --- Comptes Direction + Secrétariat ---------------------------------
    const hash = await bcrypt.hash(DEMO_PASSWORD, 12);
    for (const compte of COMPTES) {
      const [[existe]] = await conn.query('SELECT id FROM users WHERE email = ?', [compte.email]);
      if (existe) {
        await conn.query(
          'UPDATE users SET password_hash = ?, must_change_password = 0, is_active = 1 WHERE id = ?',
          [hash, existe.id]
        );
        console.log(`✓ Compte ${compte.role} existant réutilisé : ${compte.email}`);
      } else {
        const [r] = await conn.query(
          `INSERT INTO users (role, nom, prenom, email, password_hash, must_change_password, is_active)
           VALUES (?, ?, ?, ?, ?, 0, 1)`,
          [compte.role, compte.nom, compte.prenom, compte.email, hash]
        );
        c[compte.cle] = r.insertId;
        console.log(`✓ Compte ${compte.role} créé : ${compte.email}`);
      }
    }

    // Garantir le mot de passe de démonstration pour les 3 comptes du seed.
    for (const email of ['prof.demo@demo.example.tg', 'parent.demo@demo.example.tg', 'comptable.demo@demo.example.tg']) {
      await conn.query('UPDATE users SET password_hash = ?, must_change_password = 0, is_active = 1 WHERE email = ?', [hash, email]);
    }

    // --- Affectations du professeur : les 10 matières de CE1 A -----------
    const [matieres] = await conn.query(
      `SELECT cs.id AS class_subject_id, s.nom
         FROM class_subjects cs JOIN subjects s ON s.id = cs.subject_id
        WHERE cs.class_id = ? ORDER BY cs.id`,
      [classeCE1.id]
    );
    for (const m of matieres) {
      const [[existante]] = await conn.query(
        'SELECT id FROM teacher_assignments WHERE academic_year_id = ? AND teacher_id = ? AND class_subject_id = ? AND class_alias_id = ?',
        [annee.id, prof.id, m.class_subject_id, alias.id]
      );
      if (!existante) {
        const [r] = await conn.query(
          `INSERT INTO teacher_assignments (academic_year_id, teacher_id, class_subject_id, class_alias_id)
           VALUES (?, ?, ?, ?)`,
          [annee.id, prof.id, m.class_subject_id, alias.id]
        );
        c.teacherAssignmentIds.push(r.insertId);
      }
    }
    console.log('✓ Affectations du professeur complétées (10 matières × CE1 A).');

    // --- Frais de scolarité CE1 (pour les nouvelles inscriptions de démo) --
    await conn.query(
      `INSERT INTO tuition_fees (academic_year_id, class_id, frais_inscription, montant_scolarite)
       SELECT ?, ?, 5000.00, 75000.00 FROM DUAL
       WHERE NOT EXISTS (SELECT 1 FROM tuition_fees WHERE academic_year_id = ? AND class_id = ?)`,
      [annee.id, classeCE1.id, annee.id, classeCE1.id]
    );
    const [[fraisCE1]] = await conn.query(
      'SELECT id FROM tuition_fees WHERE academic_year_id = ? AND class_id = ?',
      [annee.id, classeCE1.id]
    );
    if (fraisCE1) {
      for (const modalite of ['JOURNALIER', 'HEBDOMADAIRE', 'MENSUEL', 'TRIMESTRIEL', 'SEMESTRIEL']) {
        await conn.query(
          'INSERT IGNORE INTO tuition_fee_modalities (tuition_fee_id, modalite) VALUES (?, ?)',
          [fraisCE1.id, modalite]
        );
      }
    }
    console.log('✓ Frais CE1 configurés (5 000 FCFA + 75 000 FCFA, 5 modalités).');

    // --- Photos des 8 élèves --------------------------------------------
    for (const eleve of ELEVES_PHOTOS) {
      const fichier = await telechargerPhoto(eleve);
      if (!fichier) continue;
      await conn.query('UPDATE students SET photo_path = ? WHERE matricule = ?', [`/uploads/photos/${fichier}`, eleve.matricule]);
      if (!c.photoFiles.includes(fichier)) c.photoFiles.push(fichier);
    }
    console.log('✓ Photos fictives associées aux 8 élèves de démonstration.');

    // --- Emploi du temps CE1 A ------------------------------------------
    {
      const timetableService = require('../src/services/timetableService');
      const acteur = c.directeurUserId || c.parentUserId || 1;
      const [assigns] = await conn.query(
        `SELECT ta.id, s.nom FROM teacher_assignments ta
           JOIN class_subjects cs ON cs.id = ta.class_subject_id
           JOIN subjects s ON s.id = cs.subject_id
          WHERE ta.academic_year_id = ? AND ta.teacher_id = ? AND ta.class_alias_id = ?`,
        [annee.id, prof.id, alias.id]
      );
      const parMatiere = new Map(assigns.map((a) => [a.nom, a.id]));
      let crees = 0;
      let deja = 0;
      for (const creneau of EDT) {
        const assignmentId = parMatiere.get(creneau.matiere);
        if (!assignmentId) {
          console.warn(`  ⚠ matière sans affectation : ${creneau.matiere}`);
          continue;
        }
        const [[existant]] = await conn.query(
          `SELECT id FROM timetable_slots
            WHERE academic_year_id = ? AND class_alias_id = ? AND jour_semaine = ? AND heure_debut = ?`,
          [annee.id, alias.id, creneau.jour, creneau.debut]
        );
        if (existant) { deja += 1; continue; }
        try {
          const slot = await timetableService.creerCreneau({
            academic_year_id: annee.id,
            class_alias_id: alias.id,
            teacher_assignment_id: assignmentId,
            jour_semaine: creneau.jour,
            heure_debut: creneau.debut,
            heure_fin: creneau.fin,
            salle: 'CE1 A',
          }, acteur, '127.0.0.1');
          c.timetableSlotIds.push(slot.id);
          crees += 1;
        } catch (err) {
          console.warn(`  ⚠ créneau ${creneau.jour} ${creneau.debut} non créé : ${err.message}`);
        }
      }
      console.log(`✓ Emploi du temps CE1 A : ${crees} créé(s), ${deja} déjà présent(s).`);
    }

    // --- Communiqués de démonstration -----------------------------------
    if (c.announcementIds.length === 0) {
      const announcementService = require('../src/services/announcementService');
      const acteur = c.directeurUserId || 1;
      const communiques = [
        {
          titre: 'Sortie pédagogique au Musée national',
          contenu: 'Les élèves de CE1 A participeront à une sortie pédagogique au Musée national le vendredi 18 décembre 2026. Départ à 8h00, retour prévu à 12h00. Prévoir une autorisation parentale signée et une gourde. Les parents sont invités à confirmer la participation via l’espace Parent.',
          cibles: [{ target_type: 'ALIAS', class_alias_id: alias.id }],
        },
        {
          titre: 'Conseil de classe du trimestre 1',
          contenu: 'Le conseil de classe du premier trimestre se tiendra le mercredi 17 décembre 2026 à 15h00 en salle de réunion. Les professeurs sont priés de préparer leurs appréciations et de vérifier la saisie des notes avant le 16 décembre à 18h00.',
          cibles: [{ target_type: 'ROLE', role: 'PROFESSEUR' }],
        },
      ];
      for (const communique of communiques) {
        const resultat = await announcementService.publier(communique, acteur, '127.0.0.1');
        c.announcementIds.push(resultat.announcementId);
        console.log(`✓ Communiqué publié : « ${communique.titre} » (${resultat.destinataires} destinataire(s)).`);
      }
    } else {
      console.log('✓ Communiqués de démonstration déjà présents.');
    }

    // --- Feu vert d'impression ------------------------------------------
    if (!manifest.flagsBackup) {
      const [[flags]] = await conn.query(
        `SELECT cartes_impression_autorisee, bulletins_impression_autorisee,
                proclamations_impression_autorisee, edts_impression_autorisee
           FROM school_settings WHERE id = 1`
      );
      manifest.flagsBackup = flags || null;
    }
    await conn.query(
      `UPDATE school_settings
          SET cartes_impression_autorisee = 1,
              bulletins_impression_autorisee = 1,
              proclamations_impression_autorisee = 1,
              edts_impression_autorisee = 1
        WHERE id = 1`
    );
    console.log('✓ Feu vert d’impression activé (cartes, bulletins, proclamations, EDT).');

    save();
    console.log('\n==============================================================');
    console.log('COMPLÉMENT DE DÉMONSTRATION PRÊT');
    console.log('  Directeur  : directeur.demo@demo.example.tg  / Demo12345!');
    console.log('  Secrétaire : secretaire.demo@demo.example.tg / Demo12345!');
    console.log('  Comptable  : comptable.demo@demo.example.tg  / Demo12345!');
    console.log('  Professeur : prof.demo@demo.example.tg       / Demo12345!');
    console.log('  Parent     : parent.demo@demo.example.tg     / Demo12345!');
    console.log('  Classe de démo : CE1 A — 8 élèves DEMO-0001…0008');
    console.log('  Suppression : npm run demo:reset');
    console.log('==============================================================');
  } catch (err) {
    save();
    console.error('Échec du complément de démonstration :', err.message);
    console.error('Relancez le script après correction, ou nettoyez avec npm run demo:reset.');
    process.exit(1);
  } finally {
    await conn.end();
  }
  // Le pool MySQL chargé par timetableService garde sinon la boucle d'événements ouverte.
  process.exit(0);
})();

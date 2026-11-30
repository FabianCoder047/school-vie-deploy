// Onglet Sécurité du dashboard Admin : rapport d'audit / pentest.
import { useCallback, useEffect, useState } from 'react';
import api, { messageErreur } from '../../api/axios';
import Card from '../../components/Card';
import Button from '../../components/Button';
import Badge from '../../components/Badge';
import StatCard from '../../components/StatCard';
import { IconShield, IconAlert, IconClock } from '../../layouts/sidebarIcons';

const GRAVITE_COULEUR = { CRITIQUE: 'rouge', ELEVE: 'rouge', MOYEN: 'jaune', FAIBLE: 'bleu', INFO: 'vert' };
const STATUT_COULEUR = { OUVERT: 'rouge', RISQUE_ACCEPTE: 'jaune', CORRIGE: 'vert' };
const FILTRES = ['TOUS', 'CRITIQUE', 'ELEVE', 'MOYEN', 'FAIBLE', 'INFO'];

export default function Securite() {
  const [rapport, setRapport] = useState(null);
  const [erreur, setErreur] = useState('');
  const [chargement, setChargement] = useState(true);
  const [filtre, setFiltre] = useState('TOUS');

  const charger = useCallback(() => {
    setChargement(true);
    setErreur('');
    api.get('/admin/securite')
      .then(({ data }) => setRapport(data))
      .catch((err) => setErreur(messageErreur(err, 'Audit de sécurité indisponible.')))
      .finally(() => setChargement(false));
  }, []);

  useEffect(() => { charger(); }, [charger]);

  const constats = (rapport?.constats || []).filter((c) => filtre === 'TOUS' || c.gravite === filtre);

  return (
    <>
      <h1 className="page-titre">Sécurité — audit &amp; pentest</h1>
      <p className="text-doux mb-4">
        Contrôles automatiques et tests non destructifs exécutés sur l’API, la SPA, la base et le déploiement.
        Le rapport est généré à la demande ; aucun secret n’est exposé.
      </p>

      <div className="page-actions mb-4">
        <Button variant="secondary" onClick={charger} disabled={chargement}>
          {chargement ? 'Audit en cours…' : 'Relancer l’audit'}
        </Button>
      </div>

      {erreur && <div className="auth-erreur mb-4" role="alert">{erreur}</div>}
      {chargement && !rapport && <div className="spinner" />}

      {rapport && (
        <>
          <div className="grid-4 mb-4">
            <StatCard label="Constats" valeur={rapport.resume.total} detail="au total"><IconShield /></StatCard>
            <StatCard label="Critiques" valeur={rapport.resume.critique} detail="à traiter en priorité" tonalite="rouge"><IconAlert /></StatCard>
            <StatCard label="Élevés" valeur={rapport.resume.eleve} tonalite="jaune"><IconAlert /></StatCard>
            <StatCard label="Ouverts" valeur={rapport.resume.ouverts} detail={`${rapport.resume.corriges} contrôles OK`} tonalite="vert"><IconClock /></StatCard>
          </div>

          <Card titre="Périmètre et méthodes">
            <p className="text-doux mb-2"><strong>Périmètre :</strong> {rapport.portee}</p>
            <p className="text-doux mb-2"><strong>Généré le :</strong> {new Date(rapport.genereLe).toLocaleString('fr-FR')}</p>
            <p className="text-doux">{rapport.methodes.join(' · ')}</p>
          </Card>

          <Card titre="Constats" className="mt-6">
            <div className="flex gap-2 mb-4" style={{ flexWrap: 'wrap' }}>
              {FILTRES.map((f) => (
                <Button key={f} variant={filtre === f ? 'primary' : 'secondary'} size="sm" onClick={() => setFiltre(f)}>{f}</Button>
              ))}
            </div>

            {constats.length === 0 && <p className="text-doux">Aucun constat pour ce filtre.</p>}

            <div className="grid-2">
              {constats.map((c) => (
                <div key={c.id} className="card" style={{ borderLeft: `4px solid ${c.gravite === 'CRITIQUE' ? '#b91c1c' : c.gravite === 'ELEVE' ? '#ea580c' : c.gravite === 'MOYEN' ? '#d97706' : c.gravite === 'FAIBLE' ? '#2563eb' : '#16a34a'}` }}>
                  <div className="flex-between mb-2">
                    <strong>{c.id} — {c.titre}</strong>
                    <Badge couleur={GRAVITE_COULEUR[c.gravite] || 'gris'}>{c.gravite}</Badge>
                  </div>
                  <p className="text-doux mb-2"><em>{c.categorie}</em></p>
                  <p className="mb-2">{c.description}</p>
                  <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, background: 'var(--fond-leger, #f5f5f5)', padding: 10, borderRadius: 6 }}>{c.preuve}</pre>
                  <p className="mb-2"><strong>Remédiation :</strong> {c.recommandation}</p>
                  <Badge couleur={STATUT_COULEUR[c.statut] || 'gris'}>{c.statut}</Badge>
                </div>
              ))}
            </div>
          </Card>
        </>
      )}
    </>
  );
}

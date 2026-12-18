// Onglet Sécurité du dashboard Admin : terminal d'audit et de remédiation.
// Aucune carte : une console avec saisie, historique et sortie colorée.
import { useCallback, useEffect, useRef, useState } from 'react';
import api, { messageErreur } from '../../api/axios';

const COULEURS = {
  info: '#c9d1d9',
  ok: '#3fb950',
  warn: '#d29922',
  error: '#f85149',
  cmd: '#58a6ff',
};

const BANNER = [
  { type: 'ok', text: "EPL ENFANTS DE L'ESPOIR Security Shell v1.0 — session Administrateur" },
  { type: 'info', text: 'Commandes whitelistées uniquement. Tapez `help` pour la liste.' },
  { type: 'warn', text: 'Les commandes `fix:` et `deploy:restart` demandent une confirmation. Tout est journalisé.' },
];

export default function Securite() {
  const [lignes, setLignes] = useState(BANNER);
  const [commande, setCommande] = useState('');
  const [envoi, setEnvoi] = useState(false);
  const [historique, setHistorique] = useState([]);
  const [indexHistorique, setIndexHistorique] = useState(-1);
  const [rapport, setRapport] = useState(null);
  const [erreurRapport, setErreurRapport] = useState('');
  const sortieRef = useRef(null);
  const champRef = useRef(null);

  const chargerRapport = useCallback(() => {
    api.get('/admin/securite')
      .then(({ data }) => setRapport(data))
      .catch((err) => setErreurRapport(messageErreur(err, 'Audit indisponible.')));
  }, []);

  useEffect(() => { chargerRapport(); }, [chargerRapport]);

  useEffect(() => {
    if (sortieRef.current) sortieRef.current.scrollTop = sortieRef.current.scrollHeight;
  }, [lignes]);

  const restants = (rapport?.constats || []).filter((c) => c.statut !== 'CORRIGE');

  const envoyer = async (e) => {
    e?.preventDefault();
    const saisie = commande.trim();
    if (!saisie || envoi) return;
    setCommande('');
    setIndexHistorique(-1);
    setHistorique((h) => [...h.slice(-49), saisie]);

    if (saisie === 'clear') {
      setLignes([]);
      return;
    }
    setLignes((l) => [...l, { type: 'cmd', text: `admin@school-vie:~$ ${saisie}` }]);
    setEnvoi(true);
    try {
      const { data } = await api.post('/admin/securite/terminal', { commande: saisie });
      if (data.lignes?.some((l) => l.type === 'clear')) {
        setLignes([]);
      } else {
        setLignes((l) => [...l, ...(data.lignes || [])]);
      }
    } catch (err) {
      setLignes((l) => [...l, { type: 'error', text: messageErreur(err, 'Commande impossible.') }]);
    } finally {
      setEnvoi(false);
      champRef.current?.focus();
    }
  };

  const navigationClavier = (e) => {
    if (e.key === 'ArrowUp' && historique.length) {
      e.preventDefault();
      const i = indexHistorique < 0 ? historique.length - 1 : Math.max(0, indexHistorique - 1);
      setIndexHistorique(i);
      setCommande(historique[i]);
    } else if (e.key === 'ArrowDown' && indexHistorique >= 0) {
      e.preventDefault();
      const i = indexHistorique + 1;
      if (i >= historique.length) { setIndexHistorique(-1); setCommande(''); }
      else { setIndexHistorique(i); setCommande(historique[i]); }
    } else if (e.key === 'l' && e.ctrlKey) {
      e.preventDefault();
      setLignes([]);
    }
  };

  return (
    <>
      <h1 className="page-titre">Sécurité — terminal</h1>
      <p className="text-doux mb-4">
        Console d’audit : connexions, sessions, journal, scans de vulnérabilités et corrections.
        Les commandes sensibles exigent une confirmation et sont tracées dans le journal d’activités.
      </p>

      {erreurRapport && (
        <div className="auth-erreur mb-4" role="alert">{erreurRapport}</div>
      )}

      {restants.length > 0 && (
        <div
          role="alert"
          className="mb-4"
          style={{
            background: '#7f1d1d',
            color: '#fee2e2',
            border: '2px solid #ef4444',
            borderRadius: 8,
            padding: '12px 16px',
          }}
        >
          <div className="flex-between mb-2">
            <strong style={{ color: '#fff' }}>⚠ Vulnérabilités restantes — {restants.length}</strong>
            <button
              type="button"
              onClick={chargerRapport}
              style={{ background: '#ef4444', color: '#fff', border: 'none', borderRadius: 5, padding: '4px 10px', cursor: 'pointer' }}
            >
              Réanalyser
            </button>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {restants.map((c) => (
              <li key={c.id} style={{ marginBottom: 6 }}>
                <strong style={{ color: '#fff' }}>{c.id} · {c.gravite} · {c.statut}</strong> — {c.titre}
                <div style={{ opacity: 0.9, fontSize: 12 }}>Remédiation : {c.recommandation}</div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div
        onClick={() => champRef.current?.focus()}
        style={{
          background: '#0d1117',
          color: '#c9d1d9',
          borderRadius: 8,
          border: '1px solid #30363d',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontSize: 13,
          lineHeight: 1.5,
          overflow: 'hidden',
        }}
      >
        <div style={{ background: '#161b22', padding: '8px 14px', borderBottom: '1px solid #30363d', color: '#8b949e', fontSize: 12 }}>
          ● ● ● &nbsp; security-shell — admin@school-vie
        </div>
        <div
          ref={sortieRef}
          style={{ height: 'min(62vh, 620px)', overflowY: 'auto', padding: 14, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
          role="log"
          aria-live="polite"
        >
          {lignes.map((l, i) => (
            <div key={`${i}-${l.text}`} style={{ color: COULEURS[l.type] || COULEURS.info, marginBottom: l.type === 'cmd' ? 6 : 0 }}>
              {l.text || '\u00a0'}
            </div>
          ))}
          {envoi && <div style={{ color: '#8b949e' }}>… exécution…</div>}
        </div>
        <form onSubmit={envoyer} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid #30363d', background: '#161b22' }}>
          <span style={{ color: '#3fb950' }}>admin@school-vie:~$</span>
          <input
            ref={champRef}
            autoFocus
            value={commande}
            onChange={(e) => setCommande(e.target.value)}
            onKeyDown={navigationClavier}
            placeholder="tapez help"
            aria-label="Commande du terminal sécurité"
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: '#c9d1d9',
              fontFamily: 'inherit',
              fontSize: 13,
            }}
          />
          <button type="submit" disabled={envoi || !commande.trim()} style={{ background: '#238636', color: '#fff', border: 'none', borderRadius: 5, padding: '4px 10px', cursor: 'pointer' }}>
            Entrée
          </button>
        </form>
      </div>

      <p className="text-doux mt-4" style={{ fontSize: 12 }}>
        Raccourcis : Flèche ↑ / ↓ pour l’historique · Ctrl+L pour effacer. Aucune commande OS arbitraire n’est acceptée.
      </p>
    </>
  );
}

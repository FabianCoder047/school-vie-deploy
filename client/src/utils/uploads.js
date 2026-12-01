// URL d'un fichier servi par l'API (/uploads/…).
// L'origine est déduite de VITE_API_URL (utile quand le front et l'API sont
// sur deux domaines différents en production). Les fichiers non publics
// (photos, signatures, cachets, justificatifs) exigent un token : les <img>
// ne peuvent pas envoyer d'en-tête Authorization, on l'ajoute en query.
import { getAccessToken } from '../api/tokenStore';

export function urlUpload(chemin) {
  if (!chemin) return null;
  if (String(chemin).startsWith('http')) return chemin;
  const origine = (import.meta.env.VITE_API_URL || 'http://localhost:5000/api').replace(/\/api\/?$/, '');
  const token = getAccessToken();
  const separateur = String(chemin).includes('?') ? '&' : '?';
  return `${origine}${chemin}${token ? `${separateur}token=${encodeURIComponent(token)}` : ''}`;
}

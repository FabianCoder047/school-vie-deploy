// Page de connexion (identifiant = e-mail ou téléphone).
// L'accès au site est protégé en amont par la fenêtre Basic du navigateur.
import { useState } from 'react';
import { Link, useLocation, useNavigate, Navigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { messageErreur } from '../api/axios';
import Button from '../components/Button';
import Input from '../components/Input';
import PasswordInput from '../components/PasswordInput';
import AuthVisual from '../components/AuthVisual';
import { LoginIcon } from '../components/icons';
import SchoolLogo from '../components/SchoolLogo';
import PwaInstallBanner from '../components/PwaInstallBanner';

export default function LoginPage() {
  const { user, chargement, connexion, tableauDeBord } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState(null);
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [erreur, setErreur] = useState('');
  const [envoi, setEnvoi] = useState(false);

  // Déjà connecté → tableau de bord.
  if (!chargement && user) {
    const destination = user.mustChangePassword ? '/changer-mot-de-passe' : tableauDeBord;
    return <Navigate to={destination} replace state={{ from: location }} />;
  }

  const captchaBody = () => (captcha
    ? (captcha.provider === 'turnstile'
      ? { captchaToken: captchaAnswer }
      : { captchaId: captcha.captchaId, captchaAnswer })
    : {});

  const onSubmit = async (e) => {
    e.preventDefault();
    setErreur('');
    setEnvoi(true);
    try {
      const connecte = await connexion(identifier.trim(), password, captchaBody());
      setCaptcha(null);
      setCaptchaAnswer('');
      navigate(connecte.mustChangePassword ? '/changer-mot-de-passe' : '/', { replace: true });
    } catch (err) {
      setErreur(messageErreur(err, 'Identifiants invalides.'));
      if (err?.response?.data?.captcha) {
        setCaptcha(err.response.data.captcha);
        setCaptchaAnswer('');
      }
    } finally {
      setEnvoi(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-layout">
        {/* Visuel animé à GAUCHE */}
        <AuthVisual />

        {/* Formulaire à DROITE */}
        <main className="auth-formulaire">
          <form className="auth-carte" onSubmit={onSubmit} noValidate>
            <SchoolLogo className="auth-logo" />
            <h1 className="auth-titre">EPL ENFANTS DE L'ESPOIR</h1>
            <p className="auth-sous-titre">Gestion d’établissement scolaire — connectez-vous avec votre e-mail ou votre numéro de téléphone.</p>

            {erreur && (
              <div className="auth-erreur" role="alert">{erreur}</div>
            )}

            <Input
              label="E-mail ou téléphone"
              name="identifier"
              autoComplete="username"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="ex. paul@example.com ou 90 00 00 00"
              requis
              autoFocus
            />
            <div className="mt-4">
              <PasswordInput
                label="Mot de passe"
                name="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                requis
              />
            </div>

            {captcha && (
              <div className="mt-4">
                {captcha.provider === 'local' && (
                  <p style={{ marginBottom: 6 }}>Vérification anti-bot : <strong>{captcha.question}</strong></p>
                )}
                <Input
                  label="Réponse de vérification"
                  name="captchaAnswer"
                  value={captchaAnswer}
                  onChange={(e) => setCaptchaAnswer(e.target.value)}
                  placeholder="Votre réponse"
                  requis
                />
              </div>
            )}

            <Button type="submit" variant="primary" size="lg" className="w-100 mt-6 auth-bouton" disabled={envoi}>
              <LoginIcon />
              {envoi ? 'Connexion…' : 'Se connecter'}
            </Button>

            <div style={{ marginTop: 'var(--espace-4)' }}>
              <Link to="/mot-de-passe-oublie" className="auth-lien">Mot de passe oublié ?</Link>
            </div>
          </form>
        </main>
      </div>

      {/* Bannière d'installation PWA dès l'arrivée sur le site. */}
      <PwaInstallBanner />
    </div>
  );
}

// E-mail d'alerte envoyé à l'utilisateur en cas d'activité suspecte.
function securityAlertTemplate({ prenom, titre, details }) {
  return `<!doctype html>
<html lang="fr"><body style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.6">
<h2 style="color:#b91c1c">Alerte de sécurité — EPL ENFANTS DE L'ESPOIR</h2>
<p>Bonjour ${prenom || ''},</p>
<p><strong>${titre}</strong></p>
<p>${details}</p>
<p>Si vous n'êtes pas à l'origine de cette activité, changez immédiatement votre mot de passe et contactez l'administrateur.</p>
<hr><p style="font-size:12px;color:#6b7280">Message automatique — ne pas y répondre.</p>
</body></html>`;
}

module.exports = { securityAlertTemplate };

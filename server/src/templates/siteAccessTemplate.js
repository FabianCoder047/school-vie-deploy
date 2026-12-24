// E-mail hebdomadaire envoyé au personnel avec les identifiants de la
// barrière d'accès au site (fenêtre Basic du navigateur).
function siteAccessTemplate({ username, password, prochaineRotation, loginUrl }) {
  return `<!doctype html>
<html lang="fr"><body style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.6">
<h2 style="color:#1d4ed8">EPL ENFANTS DE L'ESPOIR — accès au site</h2>
<p>Voici les identifiants d'accès au site, valables jusqu'à <strong>${prochaineRotation}</strong> :</p>
<table style="border-collapse:collapse;margin:16px 0">
  <tr><td style="padding:6px 12px"><strong>Nom d'utilisateur</strong></td><td style="padding:6px 12px;font-family:monospace;font-size:16px">${username}</td></tr>
  <tr><td style="padding:6px 12px"><strong>Mot de passe</strong></td><td style="padding:6px 12px;font-family:monospace;font-size:16px">${password}</td></tr>
</table>
<p>À l'arrivée sur <a href="${loginUrl}">${loginUrl}</a>, le navigateur affichera une fenêtre : saisissez ces identifiants,
puis connectez-vous avec votre e-mail/téléphone et votre mot de passe personnels pour accéder à votre tableau de bord.</p>
<p><strong>Ces identifiants sont renouvelés automatiquement chaque lundi</strong> et un nouvel e-mail vous sera envoyé.
Ne les transmettez pas à l'extérieur de l'établissement.</p>
<hr><p style="font-size:12px;color:#6b7280">Message automatique — ne pas y répondre.</p>
</body></html>`;
}

module.exports = { siteAccessTemplate };

# EPL ENFANTS DE L'ESPOIR — déploiement Docker "tout-en-un"

**Une seule image** contient l'API Express, la SPA React/Vite (PWA) et
**MySQL 8**. Au démarrage, l'entrypoint enchaîne :

```
snapshot MySQL embarqué → restauration de la base → admin initial (si absent) → API + SPA
```

Le schéma et les référentiels sont intégrés à l'image : **aucun seed n'est
rejoué au redémarrage**. Un compte admin initial est créé uniquement s'il
n'existe pas déjà.

Résultat : plus de service Render en échec à cause d'une base externe, plus de
CORS à synchroniser, plus de static site séparé. Une seule URL sert tout :
`/api/health`, `/api/*`, `/uploads/*` et l'interface.

> ⚠️ Sur le plan **Free**, Render ne fournit aucun disque persistant : les
> données créées après le déploiement (élèves, notes, uploads) sont perdues au
> réveil, même si la base n'est pas re-seedée. Pour conserver ces données,
> passer en Starter avec un disque monté sur `/data` (voir §3).

---

## 1. Démarrage local

```bash
cd school-app
cp .env.example .env
# Remplacez les valeurs d'exemple dans .env avant le démarrage.
docker compose up -d --build
docker compose logs --tail=100 app
```

Ouvrir **http://localhost:5000** (le port est lié à localhost uniquement).
Vérification :

```bash
curl http://localhost:5000/api/health
# {"status":"ok",...}
```

Commandes utiles :

```bash
docker compose restart app          # redémarrer
docker compose down                 # arrêter (les données restent dans le volume)
docker compose down -v              # arrêter ET supprimer la base
docker compose exec app sh          # shell dans le conteneur
```

### Compte admin initial

Renseignez `ADMIN_EMAIL` et un `ADMIN_PASSWORD` temporaire avant le premier
démarrage. L'administrateur est créé seulement s'il n'existe pas déjà.
Supprimez ensuite `ADMIN_PASSWORD` du `.env` et changez le mot de passe dans
l'application. Un redémarrage ne réinitialise pas le mot de passe.

## 2. Déploiement sur un VPS OVH

Suivre [DEPLOY-VPS.md](DEPLOY-VPS.md) pour l'installation de Docker sur le VPS,
la configuration DNS et Caddy/HTTPS, les mises à jour et les sauvegardes.

---

## 3. Persistance des données

Tout ce qui doit survivre à un redéploiement est sous **`/data`** :

| Chemin | Contenu |
|---|---|
| `/data/mysql` | base MySQL 8 (tables, élèves, notes…) |
| `/data/uploads` | photos, logo, signature, justificatifs |
| `/data/.seeded` | marqueur "seed déjà joué" |

En local, le volume nommé `school-vie-data` du `docker-compose.yml` assure la
persistance. **Sur Render, il faut attacher un disque persistant monté sur
`/data`**. Sans disque persistant, la base est réinitialisée à
chaque redémarrage : utilisable pour une démo, pas pour une école réelle.

Sauvegarde depuis l'hôte :

```bash
docker compose exec app sh -c \
  "mysql --protocol=socket -uroot school_vie_db_004774 --default-character-set=utf8mb4" \
  > backup-$(date +%F).sql
```

---

## 4. Déploiement sur Render (ancien guide)

Le fichier `render.yaml` a été converti en **Blueprint Docker** : un seul
service `school-vie-api` (runtime `docker`, plan Starter, disque `/data`,
healthcheck `/api/health`). Le push sur la branche `main` du dépôt
`FabianCoder047/school-vie-deploy` déclenche le redéploiement.

1. Pousser les fichiers sur `school-vie-deploy` (dépôt miroir branché sur Render) :
   ```bash
   git push deploy main
   ```
2. Si Render n'applique pas automatiquement le blueprint (changement de
   runtime), aller dans le Dashboard → **Blueprint** → **Sync** ; vérifier
   que `school-vie-api` est bien en **Docker** avec un disque `/data`.
3. Renseigner les variables `sync: false` pour l'administrateur initial
   (`ADMIN_EMAIL`, `ADMIN_PASSWORD`) et, si nécessaire, les paramètres d'e-mail
   (`MAIL_USERNAME`, `MAIL_PASSWORD`, `MAIL_FROM`, clés API). Les secrets JWT et
   le mot de passe MySQL sont générés automatiquement par le blueprint.
4. Changer le mot de passe admin dans l'application après la première
   connexion. L'entrypoint ne réinitialise pas le mot de passe d'un compte
   existant au redémarrage.
5. L'ancien Static Site `school-vie-app` n'est plus nécessaire : la SPA est
   servie par l'API. Mettre à jour les liens/DNS vers l'URL unique.
6. Vérifier : `curl https://school-vie-api.onrender.com/api/health`.

> **Base existante** : si vous voulez conserver la base Aiven (et ses données)
> au lieu de la base locale du conteneur, renseignez `DB_HOST`, `DB_PORT=18922`,
> `DB_USER`, `DB_PASSWORD`, `DB_SSL=true` et `DB_SKIP_CREATE_DATABASE=true`.
> L'entrypoint détecte un `DB_HOST` externe et ne démarre pas MySQL local.

---

## 4. Dépannage

| Symptôme | Cause / solution |
|---|---|
| `Variables d'environnement manquantes : DB_USER…` | Une variable obligatoire manque : vérifier `.env.example` et les valeurs non vides dans `.env`. |
| `Impossible de se connecter à MySQL au démarrage` | Logs MySQL dans `/data/mysqld.log` (via `docker compose exec app cat /data/mysqld.log`). |
| Page blanche sur `/` | Vérifier que le build Vite a bien produit `frontend-dist/index.html` dans l'image. |
| Routes React en 404 | Le fallback SPA est dans `server/src/app.js` (servi uniquement si `FRONTEND_DIST_DIR` est défini). |
| Photos perdues | `UPLOADS_DIR` doit rester `/data/uploads` et le volume `/data` doit être monté. |
| Admin oublié | Utiliser la récupération de mot de passe ou réinitialiser le compte de façon contrôlée depuis la base. |
| Données perdues après suppression du conteneur | Le volume `school-vie-data` a peut-être été supprimé ; restaurer une sauvegarde externe. |

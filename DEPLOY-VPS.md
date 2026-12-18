# Déployer EPL ENFANTS DE L'ESPOIR sur un VPS OVH (Linux)

Cette procédure utilise Docker Compose pour l'application et MySQL, et Caddy
sur l'hôte pour le HTTPS automatique. Le conteneur applicatif n'est exposé
qu'en local sur `127.0.0.1:5000`; seules les connexions web HTTPS passent par
Caddy. Les données MySQL et les fichiers envoyés sont conservés dans le volume
Docker `/data`.

## 1. Préparer le VPS et le domaine

1. Utiliser une version maintenue d'Ubuntu ou Debian et conserver SSH sur le
   port 22. Mettre à jour le système :
   ```bash
   sudo apt update && sudo apt upgrade -y
   sudo apt install -y git openssl
   ```
2. Installer **Docker Engine et le plugin Docker Compose** en suivant la
   documentation officielle correspondant à la distribution :
   [Ubuntu](https://docs.docker.com/engine/install/ubuntu/) ·
   [Debian](https://docs.docker.com/engine/install/debian/).
   Le VPS est la machine où Docker doit être installé ; Docker Desktop n'est
   pas nécessaire.
3. Créer un enregistrement DNS `A` pour le domaine de l'école vers l'IPv4 du
   VPS. Ajouter un enregistrement `AAAA` uniquement si IPv6 est configuré et
   joignable sur ce VPS.
4. Autoriser les ports TCP **22, 80 et 443** dans le pare-feu OVH et le
   pare-feu Linux. Avec UFW :
   ```bash
   sudo ufw allow OpenSSH
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw enable
   ```
   Ne pas ouvrir les ports MySQL `3306` ni application `5000`.
5. Installer Caddy sur l'hôte en suivant les
   [instructions officielles Linux](https://caddyserver.com/docs/install).

## 2. Récupérer le projet et configurer les secrets

Depuis le VPS, cloner le dépôt GitHub privé avec une clé SSH de déploiement
ayant un accès en lecture seule :

```bash
ssh-keygen -t ed25519 -C "school-vie-vps"
cat ~/.ssh/id_ed25519.pub
```

Ajouter la clé **publique** affichée dans les paramètres GitHub du dépôt
(*Settings → Deploy keys*, lecture seule), puis cloner le dépôt :

```bash
git clone git@github.com:FabianCoder047/school-vie-project.git
cd school-vie-project
cp .env.example .env
chmod 600 .env
```

Modifier `.env` et remplacer les valeurs d'exemple :

- `APP_PORT=127.0.0.1:5000`
- `CLIENT_URL=https://ecole.example.org`
- `RESET_PASSWORD_URL=https://ecole.example.org/reinitialiser-mot-de-passe`
- `ADMIN_EMAIL` et un mot de passe admin temporaire aléatoire (par exemple,
  généré avec `openssl rand -hex 24`)
- `DB_PASSWORD` et les deux secrets JWT avec des valeurs aléatoires différentes
- laisser `MAIL_DRY_RUN=true` jusqu'à ce qu'un fournisseur mail soit configuré.

Générer une valeur aléatoire avec `openssl rand -hex 32` (répéter séparément
pour chaque secret). Ne pas coller les secrets dans Git ou dans un ticket.
L'exemple `ecole.example.org` doit être remplacé par le vrai domaine.

> Le mot de passe admin configuré sert uniquement à créer l'administrateur
> s'il n'existe pas. Au premier lancement réussi, retirez la ligne
> `ADMIN_PASSWORD` du `.env` (elle est facultative), puis changez le mot de
> passe dans l'application. Les redémarrages ne réinitialisent pas un compte
> admin existant.

## 3. Démarrer l'application

```bash
sudo docker compose up -d --build
sudo docker compose logs --tail=100 app
curl http://127.0.0.1:5000/api/health
```

Le health check doit répondre avec `"status":"ok"`. Le premier build peut
prendre plusieurs minutes. Les données restent dans le volume Docker
`school-vie-data` lors des mises à jour ou redémarrages.

## 4. Activer le HTTPS Caddy

Modifier le domaine d'exemple dans le fichier `Caddyfile` à la racine du
projet :

```caddyfile
ecole.example.org {
    encode zstd gzip
    reverse_proxy 127.0.0.1:5000
}
```

Installer cette configuration, puis vérifier/relancer Caddy :

```bash
sudo cp Caddyfile /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Après propagation DNS, ouvrir `https://ecole.example.org`, vérifier la
connexion admin et tester `https://ecole.example.org/api/health`. Caddy obtient
et renouvelle automatiquement le certificat TLS si les ports 80/443 sont
joignables et que le DNS pointe vers le VPS.

## 5. Mises à jour et sauvegardes

Pour déployer une nouvelle version :

```bash
git pull
sudo docker compose up -d --build
sudo docker compose logs --tail=100 app
```

Sauvegarder la base **et** les fichiers uploadés. Exemple de sauvegarde
manuelle dans le dossier `backups/` :

```bash
mkdir -p backups
sudo docker compose exec -T app \
  mysqldump --protocol=socket -uroot --single-transaction school_vie_db_004774 \
  > "backups/db-$(date +%F).sql"
sudo docker compose exec -T app tar -czf - -C /data uploads \
  > "backups/uploads-$(date +%F).tar.gz"
```

Copier régulièrement ces sauvegardes **hors du VPS** et tester leur
restauration. Les données scolaires et les pièces jointes contiennent des
informations personnelles : limiter l'accès aux sauvegardes et les chiffrer.
Ne pas utiliser `docker compose down -v` en production : `-v` efface le volume
contenant la base et les fichiers.

## Dépannage

- `curl` local ne répond pas : `sudo docker compose ps` puis
  `sudo docker compose logs --tail=100 app`.
- Le site n'obtient pas de certificat : vérifier DNS, IPv4/IPv6, pare-feu OVH
  et l'accès entrant aux ports 80/443.
- Les données ont disparu : ne pas recréer/supprimer le volume ; restaurer la
  dernière sauvegarde. Sans sauvegarde externe, les données ne sont pas
  récupérables après la perte du disque du VPS.

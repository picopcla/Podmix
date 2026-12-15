# Déploiement du backend PodMix et bascule vers l'API authentifiée

Procédure écrite le 15/12/2026. **Rien de ceci n'a été déployé** : sur la VM
(`mb4-virtual`), l'utilisateur `fmsa` n'est pas dans le groupe `docker` et le
socket est `root:docker` en `srw-rw----`, donc `docker ps` répond
`permission denied while trying to connect to the Docker daemon socket at
unix:///var/run/docker.sock`. Le déploiement demande un accès Docker accordé
par Emmanuel (ou exécuté par lui) ; ne pas contourner ce refus.

## Ce qui est protégé, ce qui reste public

Dès que `PODMIX_API_TOKEN` est posé (non vide), toutes les routes API exigent
`Authorization: Bearer <jeton>` (comparaison à temps constant, 401 JSON
sinon), sauf :

| Route | Pourquoi elle reste publique | Garde-fou |
|---|---|---|
| `GET /health` | Sonde Docker/Caddy | Ne révèle que statut, `authRequired`, et version/commit si l'environnement les fournit |
| `GET /s/<jeton>` | Page de partage pour un tiers sans l'app | Jeton aléatoire 192 bits, stocké haché, expiration 30 jours par défaut ; la création `POST /v1/shares` est protégée |
| `GET\|HEAD /v1/cast/<jeton>` | Relais audio consommé par une enceinte (Bose SoundTouch / Cast), incapable d'envoyer un en-tête `Authorization` | UUID4 aléatoire, durée de vie 24 h par défaut, format vérifié ; la création `POST /v1/cast/sessions` est protégée |
| `OPTIONS *` | Pré-vol CORS, envoyé sans `Authorization` | Aucune donnée dans la réponse |

Points à vérifier côté app **avant** de poser le jeton, parce qu'ils ne sont
pas des appels `fetch` ordinaires :

- `GET /v1/live-sets/stream` est protégé : le lecteur (Media3) et le
  téléchargeur doivent envoyer l'en-tête pour les URL de l'API, sinon la
  lecture et le téléchargement des DJ sets répondront 401. Le cast, lui,
  continue de marcher : l'enceinte reçoit l'URL `/v1/cast/<jeton>`.
- Le SSE `GET /v1/detection-jobs/<id>/events` est protégé ; `EventSource` ne
  sait pas envoyer d'en-tête, donc l'app recevra 401 puis basculera sur son
  sondage de repli déjà présent. `POST /v1/detection-jobs/statuses`
  (`{"ids": [...]}`, 100 maximum) permet de rafraîchir toute la file en un
  appel authentifié.
- Le service Android des timestamps Web (`/v1/web-timestamp-jobs/...`) doit
  aussi envoyer le jeton.

Sans `PODMIX_API_TOKEN`, le comportement est l'ancien (aucune
authentification) avec un avertissement explicite au démarrage : c'est la
bascule douce, pas un état final.

## Ordre de bascule

1. **Jeton** — Emmanuel le génère lui-même (par exemple `openssl rand -hex 32`
   sur sa machine), le garde dans son gestionnaire de mots de passe. Jamais
   dans le chat, Git, un log ou une capture.
2. **Nouvelle app d'abord**, jeton saisi dedans. L'ancien backend ignore
   l'en-tête `Authorization` : l'app à jour marche avant tout changement
   serveur. Vérifier lecture, téléchargement DJ, analyses et timestamps Web.
3. **Sauvegarde SQLite** (aucune sauvegarde du volume n'existait à l'audit) :
   la base est `/app/server/data/podmix.sqlite3` dans le volume `podmix-data`.
   Avec l'accès Docker, depuis le dossier du projet sur la VM :

   ```bash
   docker compose stop api
   docker compose cp api:/app/server/data/podmix.sqlite3 ./podmix-avant-bascule.sqlite3
   docker compose start api
   ```

   Garder la copie hors du volume et vérifier qu'elle s'ouvre
   (`sqlite3 podmix-avant-bascule.sqlite3 'PRAGMA integrity_check;'`).
   Répéter ensuite une sauvegarde régulière ; ce volume contient les jobs,
   le cache catalogue, les sessions cast et les partages.
4. **Nouveau backend, jeton encore vide.** Déployer le code, poser
   `PODMIX_COMMIT` (et `PODMIX_VERSION` si elle existe) sur les valeurs
   réellement déployées, reconstruire, puis vérifier : `GET /health` annonce
   `authRequired: false` et le bon commit, l'avertissement apparaît dans les
   logs, un refresh RSS renvoie un `ETag`, le second avec `If-None-Match`
   renvoie 304 (vérifier aussi à travers Caddy/Cloudflare, pas seulement en
   local), et l'app fonctionne normalement.
5. **Poser `PODMIX_API_TOKEN`** dans l'environnement Compose de la VM
   (fichier non versionné, permissions `600`), puis recréer le conteneur.
   Vérifier : `/health` annonce `authRequired: true` ; une route API sans
   jeton répond 401 ; la même avec le jeton répond normalement ; un partage
   existant et un cast Bose marchent toujours ; lecture et téléchargement
   d'un DJ set marchent depuis l'app.

## Rollback

- **Le plus rapide** : vider `PODMIX_API_TOKEN` et recréer le conteneur.
  L'API redevient ouverte, tout le reste (304, gzip, caches) reste en place.
- **Code** : revenir à l'image ou au commit précédent. Aucun changement de
  schéma SQLite n'a été fait (seule une clé interne de cache négatif peut
  apparaître dans `catalog_cache.response_json`, ignorée par l'ancien code),
  donc la base reste lisible par l'ancienne version.
- **Base** : restaurer la sauvegarde seulement en cas de corruption avérée,
  conteneur arrêté, puis redémarrer.

## Hygiène connue

- Logs : rotation `json-file` 10 Mo × 3 posée dans `compose.yaml`.
- Mémoire : aucune limite posée volontairement. Le conteneur a été vu à
  794 Mio RSS avec le fallback audio NumPy/ffmpeg dans le même processus ;
  une limite devinée le ferait tuer en pleine analyse. Mesurer d'abord
  (`docker stats` pendant un fallback audio), puis calibrer.
- `deploy/update.json` est **périmé** : il annonce `1.0.229-ng`
  (versionCode 10229) alors que cet APK est absent d'après l'audit du
  15/12/2026. Ne pas le déployer tel quel et ne pas l'éditer à la main :
  le régénérer depuis l'APK réellement publié, avec son vrai SHA-256.
- Les pochettes déjà en cache SQLite peuvent encore pointer vers les
  anciennes URL Deezer `cover_xl` ; seules les nouvelles résolutions sont en
  taille bornée. Purger `catalog_cache` est possible mais ferait re-chercher
  tous les liens : à décider, pas fait ici.
- Le cache amont RSS (validateurs + empreinte + parsé) est en mémoire,
  32 flux maximum : il repart vide à chaque redémarrage, sans conséquence
  autre qu'un premier refresh complet.

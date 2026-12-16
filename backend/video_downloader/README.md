# Module Video Downloader

Le téléchargeur est un module du service Express principal MARCO-XMD. Il est monté dans `backend/server.js` et n’est pas un service Render indépendant. L’interface responsive est servie par `frontend/public/tools/video/`.

## Fonctionnement

1. `GET /api/video/info?url=...` valide l’URL HTTPS et demande les métadonnées à `yt-dlp`.
2. `POST /api/video/download` crée une tâche asynchrone et renvoie un `jobId`.
3. `GET /api/video/progress/:jobId` transmet la progression réelle de `yt-dlp` par SSE.
4. `GET /api/video/status/:jobId` fournit le repli par interrogation périodique.
5. `GET /api/video/stream/:jobId` sert le fichier avec prise en charge des requêtes Range.
6. `GET /api/video/save/:jobId` force l’enregistrement sur l’appareil.
7. `DELETE /api/video/:jobId` annule une tâche active et supprime ses fichiers.

Les erreurs `yt-dlp`, les tâches expirées et les fichiers temporaires sont nettoyés côté serveur. Les cookies YouTube sont lus uniquement depuis `backend/video_downloader/cookies.txt` ou `YOUTUBE_COOKIES_B64`; ils ne doivent jamais être ajoutés à Git.

## Protections et limites

- HTTPS obligatoire, sans identifiant, mot de passe ni port personnalisé.
- Liste blanche stricte des domaines supportés : YouTube, TikTok, Instagram, Facebook et X/Twitter.
- Les playlists sont désactivées.
- Durée maximale : 2 heures.
- Taille maximale : 1 Gio.
- Deux téléchargements actifs au maximum par instance Render et un par adresse IP.
- Délai maximal d’une tâche : 30 minutes; analyse des métadonnées : 60 secondes.
- Requêtes Range contrôlées et aucun chemin de fichier fourni par le client.
- Les tâches et fichiers expirent après une heure, avec nettoyage périodique.
- Aucun contournement de DRM, paywall ou contrôle d’accès n’est effectué. L’utilisateur doit disposer des droits nécessaires et respecter les conditions de la plateforme.

Ces limites sont adaptées au service Render existant et peuvent être ajustées dans `routes.js` après mesure de la capacité réelle de l’instance. Un stockage éphémère Render signifie que les fichiers ne sont pas une archive durable.

## Versions

Les versions de production sont verrouillées au niveau du dépôt :

- Node.js `22.23.5`
- npm `10.9.9`
- Python `3.11.2`
- yt-dlp `2026.11.23` dans `requirements.lock.txt`
- FFmpeg `5.1.9` via le paquet Debian fixé dans le `Dockerfile`

Le module réutilise le virtualenv créé par `build.sh`; aucun service Python séparé n’est nécessaire.

## Variables Render

Aucune variable supplémentaire n’est nécessaire pour le fonctionnement public. Les variables déjà présentes sont conservées : `YOUTUBE_COOKIES_B64` est facultative et `PORT` est fourni par Render. Les cookies doivent être utilisés uniquement pour des médias auxquels le compte configuré a légitimement accès.

## Tests locaux

Depuis la racine du dépôt :

```bash
node --check backend/video_downloader/routes.js
node --check frontend/public/tools/video/app.js
node --test backend/video_downloader/test/routes.test.js
```

Un test réel de téléchargement dépend d’une URL de média autorisée, de la disponibilité réseau du fournisseur et des restrictions du compte. Il ne doit pas être simulé ni déclaré réussi sans exécution.

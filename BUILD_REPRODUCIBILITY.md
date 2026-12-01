# Build reproductible et chaîne d’approvisionnement

## Source de vérité

Render et la CI utilisent le même `Dockerfile`; Render ne lance pas un build Node natif distinct. Les versions actuellement retenues sont :

| Couche | Version/source épinglée | Contrôle de build |
|---|---|---|
| Node.js | `22.23.5`, image officielle `node:22.23.5-bookworm-slim` par digest SHA-256; cible `linux/amd64` | `.node-version`, `package.json.engines.node`, `build.sh` |
| npm | `10.9.9`, livré avec cette image Node | `package.json.packageManager`, `build.sh` |
| Certificats CA | paquet Debian `ca-certificates=20230311+deb12u1` depuis le snapshot daté | pin dans `Dockerfile` |
| Python | `3.11.2`; paquet Debian `3.11.2-6+deb12u9` | snapshot Debian et assertions `build.sh` |
| ffmpeg | paquet Debian `7:5.1.9-0+deb12u1` | snapshot Debian et assertions `build.sh` |
| Dépôts OS | Debian Bookworm et Bookworm Security au timestamp `20261128T000000Z` | sources APT immuables dans `Dockerfile` |
| Dépendances Node | toutes versions/transitives et intégrités du lock npm committé | `npm ci --omit=dev` |
| Dépendances Python | pins transitifs et hashes SHA-256 | `requirements.lock.txt`, installé par `pip --require-hashes` |
| yt-dlp | `2026.11.23`, unique installation dans le venv Python | `requirements.in`, lock, assert du build; les trois sélecteurs de code utilisent `yt-dlp` via `PATH` |
| edge-tts | `7.4.2`, dans le même venv | lock, import de version et test `edge-tts --help` |

L’image de base est `node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb`. Le timestamp Debian fige l’index de paquets et donc la résolution des dépendances système transitives; les versions de Python et ffmpeg utilisées en direct sont aussi explicitement fixées dans le Dockerfile. Les sources sont signées par la clé Debian déjà présente dans l’image et APT vérifie leurs signatures.

Cette variante slim n’embarque pas de magasin de certificats CA : le build supprime d’abord les listes APT héritées de l’image Node, puis récupère `ca-certificates=20230311+deb12u1` depuis le même snapshot via HTTP, avec `Signed-By` sur le trousseau Debian déjà présent. APT vérifie les signatures de l’index `InRelease` et les empreintes des paquets; après installation du magasin CA, le build bascule vers HTTPS pour les installations Python et ffmpeg. Cette purge préalable évite qu’une source Debian flottante ou concurrente ne participe à la première résolution.

## Outils et fonctionnalités runtime

Les appels observés dans le code utilisent `yt-dlp`, `edge-tts` et `ffmpeg` comme exécutables depuis le `PATH`. Le downloader passe le chemin ffmpeg à yt-dlp. `backend/video_downloader/lib/ytdlp.js` sélectionne Deno s’il existe et sinon Node; le conteneur n’installe pas Deno et utilise Node, déjà épinglé. Il ne faut pas ajouter Deno sans besoin vérifié et mise à jour du lock de runtime.

Les modules downloader, watch et helper ne choisissent plus `bin/yt-dlp`. `.dockerignore` exclut une éventuelle copie locale du contexte Docker; `build.sh` contient aussi un garde-fou contre cette ancienne installation. `bin/yt-dlp` est ignoré par Git. Le programme de démarrage et le build vérifient que les outils requis sont présents.

`ffmpeg-static` a été retiré après recherche de ses imports/usages dans les sources : aucun usage applicatif n’a été trouvé. Les appels runtime utilisent le binaire système `ffmpeg`, désormais épinglé au snapshot Debian. Son retrait élimine aussi son téléchargement de binaire postinstall hors du contrôle du lock npm; le lock npm a été régénéré et vérifié contre le manifeste.

## Construire et vérifier

Le contrôle utilisé en production et dans la CI est :

```sh
docker build --pull --tag marco-xmd:check .
```

Il vérifie Node/npm/Python et les paquets Debian, copie `.node-version` dans l’étape d’installation avant son assertion, exécute `npm ci --omit=dev`, installe le lock Python avec `--require-hashes`, puis vérifie les versions et exécutables yt-dlp, edge-tts et ffmpeg sans contacter les fournisseurs TTS ou vidéo. Le démarrage normal utilise ensuite `./start.sh`.

La CI GitHub Actions exécute la même commande sur chaque push à `main` et chaque pull request. Render pointe sur ce Dockerfile et laisse son `CMD` démarrer le service.

## Mettre à jour les dépendances

### npm / Node.js

1. Choisir une version LTS Node supportée et relever la version npm livrée avec cette publication.
2. Mettre à jour `.node-version`, `engines.node`, `packageManager` et les constantes d’assertion du build.
3. Mettre à jour le tag **et le digest de l’image officielle**, après vérification du manifeste amont. Ne jamais remplacer le digest par un tag seul.
4. Sous le runtime exactement épinglé, mettre à jour une dépendance explicitement vers sa version voulue (`npm install --save-exact nom@version`), examiner les changements du manifeste et du lockfile, puis exécuter `npm ci --omit=dev` et la CI.

### Python

1. Modifier `requirements.in` avec des versions directes exactes.
2. Avec `uv` et la cible Python 3.11, régénérer le lock :

   ```sh
   uv pip compile --generate-hashes --python-version 3.11 \
     --output-file requirements.lock.txt requirements.in
   ```

3. Examiner toutes les versions transitives; ne pas enlever les hashes. Vérifier que `requirements.txt` continue d’inclure le fichier de lock et exécuter le build de l’image.

### Paquets système / Debian

1. Choisir et documenter un nouveau timestamp de snapshot Debian après revue des mises à jour de sécurité.
2. Mettre à jour ensemble les deux URLs de snapshot, les pins Debian directs et leurs assertions dans `build.sh`.
3. Vérifier dans ce snapshot les versions exactes de `ca-certificates`, `python3.11`, `python3.11-venv` et `ffmpeg`; construire et tester l’image complète.
4. Ne pas utiliser `latest`, un dépôt Debian flottant, ni `|| true`. Un snapshot figé ne reçoit pas automatiquement les correctifs de sécurité : il faut donc le faire avancer régulièrement et de façon contrôlée.

### CI / Render

Garder le build CI sur `docker build --pull ...` et Render en environnement Docker avec le même `Dockerfile`. Toute voie Node native Render ou installation séparée de Python/yt-dlp réintroduirait une chaîne divergente et ne doit pas être ajoutée sans migration et tests correspondants.

## Portée de la garantie

Cette configuration vise la répétabilité des **versions et sources** Node/npm, Python, paquets Debian, ffmpeg, yt-dlp, edge-tts et dépendances applicatives. L’image Debian est fixée par digest; les dépôts APT sont figés à un instant; les paquets npm/Python ont leurs lockfiles et hashes. Ce n’est pas une promesse de digest d’image OCI bit-à-bit identique : timestamps, métadonnées de build et différences de l’outillage BuildKit peuvent influencer les octets finaux. Le choix de fixer une architecture amd64 est délibéré.

Les tests de build nécessitent Docker et un accès réseau aux dépôts/verrous. Un build local réussi ne valide pas l’accès YouTube/Edge TTS, les secrets de production, ni les permissions de Render; ces intégrations doivent être testées séparément sans prétendre à une validation hors ligne.

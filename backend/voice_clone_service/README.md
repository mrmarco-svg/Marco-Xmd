# Worker privé de clonage vocal Qwen3-TTS

Ce service optionnel produit un WAV en clonant une voix à partir d’un échantillon WAV et de sa transcription. Il est séparé du Dockerfile du site principal : sa dépendance PyTorch avec CUDA et ses poids de modèle ne sont jamais installés dans le build Render de Marco-XMD. Aucun compte fournisseur ni aucune clé API n’est utilisé.

## Déploiement dédié

L’image utilise Python 3.12.3, PyTorch/Torchaudio 2.6.0 avec CUDA 12.4 et des dépendances Python transitives épinglées par versions et hashes dans `requirements.lock.txt`. Le checkpoint `Qwen/Qwen3-TTS-12Hz-0.6B-Base` est téléchargé au démarrage depuis la révision immuable `5d83992436eae1d760afd27aff78a71d676296fc`; le cache du modèle est conservé dans le volume Docker `qwen-model-cache`. Le dépôt de tokenizer/modèle Qwen indique une licence Apache-2.0 et la prise en charge du français.

Sur un hôte Linux avec Docker Compose et pilotes NVIDIA compatibles :

```sh
cd backend/voice_clone_service
docker compose up --build -d
docker compose logs -f voice-clone
```

Le premier démarrage télécharge les poids publics depuis Hugging Face et charge le modèle en mémoire. Il faut prévoir une machine dédiée avec un GPU NVIDIA et assez de mémoire disponible pour le modèle; le téléchargement et le démarrage initial peuvent prendre plusieurs minutes. Le service n’a pas été exécuté dans l’environnement de développement actuel, qui ne dispose pas d’un GPU dédié. Tester la latence, la mémoire GPU et la qualité audio sur la machine cible avant de l’ouvrir aux utilisateurs.

Le worker n’a volontairement ni authentification par clé ni port publié sur l’hôte. Il écoute sur le port 8020 à l’intérieur du réseau Docker `voice-private`. Ne publiez pas ce port sur Internet. La web-app doit joindre le worker par un réseau privé de confiance; par exemple, `VOICE_CLONE_URL=http://voice-clone:8020` fonctionne uniquement si les deux services partagent le réseau Docker. Le service Marco-XMD actuel sur Render n’est pas automatiquement relié à ce réseau. Ne configurez pas une URL publique arbitraire et ne rendez pas le worker accessible publiquement sans concevoir d’abord une authentification/règle réseau appropriée.

## Parcours de clonage et confidentialité

La web-app vérifie `GET /health`, puis transmet `POST /v1/clone` en multipart au worker. Le formulaire exige le texte, la transcription de l’échantillon, un WAV de 1 à 30 secondes et une confirmation explicite que l’utilisateur possède la voix ou a reçu l’autorisation. Le worker valide le WAV, le garde dans un fichier temporaire pendant l’inférence et le supprime dans un bloc `finally`. Il ne conserve pas de profil vocal. Le texte de référence et le texte à générer ne sont pas écrits dans les journaux. Le WAV généré revient à Marco-XMD et est stocké comme fichier temporaire, supprimé au premier balayage après 30 minutes ou par l’utilisateur.

Le proxy de l’app est inactif tant que `VOICE_CLONE_URL` n’est pas défini et que le worker ne répond pas `ready: true`. La section de clonage de la page reste désactivée dans cet état. Les deux endpoints de génération passent par la limite de 20 demandes par heure et par IP existante. Les requêtes de génération sont synchrones; une requête peut durer jusqu’à trois minutes. Une file d’attente et des limites par utilisateur ne sont pas encore incluses.

## Mettre à jour les dépendances

Modifiez `requirements.in`, puis régénérez le verrou Linux x86_64/Python 3.12 et les hashes avec une version UV validée :

```sh
uv pip compile requirements.in \
  --python-version 3.12 \
  --python-platform x86_64-unknown-linux-gnu \
  --torch-backend cu124 \
  --index https://download.pytorch.org/whl/cu124 \
  --generate-hashes --emit-index-url \
  -o requirements.lock.txt
```

L’image installe uniquement avec `pip install --require-hashes -r requirements.lock.txt`. Pour changer le modèle, sélectionnez et vérifiez ses révisions publiques, mettez à jour `QWEN_MODEL_ID`/`QWEN_MODEL_REVISION` dans `Dockerfile` et `compose.yaml`, puis testez la compatibilité du paquet et des poids avant publication. Les versions des paquets Debian système et l’image Python de base ne sont pas verrouillées par digest; ne présentez pas ce worker comme entièrement reproductible au niveau système.

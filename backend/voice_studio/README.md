# MarcoVoice Creator

MarcoVoice Creator convertit du texte en MP3 au moyen du programme `edge-tts`. Il ne demande ni compte utilisateur ni clé API fournisseur. La dépendance Python est verrouillée dans `requirements.in` et `requirements.lock.txt`, conformément à la procédure de build du dépôt.

## Voix et contrôles

L’interface propose 18 identifiants de voix francophones pour la France, le Canada, la Belgique et la Suisse. Elle transmet directement l’identifiant choisi à Edge TTS. Le serveur valide les réglages de débit, de tonalité et de volume. Le contrôle de disponibilité vérifie la présence de l’exécutable; la synthèse réelle utilise le service vocal en ligne d’Edge TTS. Le texte soumis est donc transmis à ce service et ne doit pas contenir de renseignements confidentiels. MarcoVoice n’utilise pas de clé API pour cette fonction.

## Clonage privé Qwen3-TTS

Le clonage est une fonction facultative distincte d’Edge TTS. Le worker isolé `backend/voice_clone_service` utilise Qwen3-TTS Base 0.6B, une révision de modèle immuable et des dépendances Python épinglées avec hashes. Son image est construite séparément, pour une machine dédiée avec GPU CUDA. Elle n’ajoute pas PyTorch ni les poids du modèle au build web principal. Consultez [la documentation du worker](../voice_clone_service/README.md) pour l’installation, le cache persistant et la configuration réseau.

Le clonage reste désactivé par défaut. Il faut définir `VOICE_CLONE_URL` dans l’environnement serveur pour relier Marco-XMD à un worker privé joignable et prêt. L’exemple Docker Compose place uniquement le worker sur son réseau de conteneurs et ne publie aucun port hôte; il ne relie pas automatiquement le service Render actuel. N’exposez pas le worker sur Internet : il ne fournit volontairement pas d’authentification par clé. Quand le worker ne répond pas `ready: true`, l’interface affiche son état et laisse le clonage désactivé.

Une génération nécessite un fichier WAV de 1 à 30 secondes, sa transcription exacte et une confirmation du droit d’utiliser la voix. L’échantillon est supprimé à la fin de la requête et aucun profil vocal n’est conservé. L’audio généré est temporaire. La limite de 20 demandes par heure et par IP s’applique aux endpoints de génération. Les requêtes sont synchrones et peuvent durer jusqu’à trois minutes; une file d’attente et des limites par utilisateur ne sont pas encore implémentées. Validez le démarrage GPU, l’usage mémoire, la latence et la qualité sur la ressource cible avant une activation en production.

## Audios temporaires

Les fichiers MP3 et WAV sont placés dans `backend/voice_studio/tmp` et associés à un jeton aléatoire de 128 bits. Les routes de lecture et de téléchargement acceptent les plages d’octets et envoient des en-têtes `no-store`. La route de suppression enlève l’audio associé au jeton. Un balayage périodique, toutes les cinq minutes, supprime les audios de plus de 30 minutes. Cette suppression peut se produire au premier balayage après l’expiration.

## Mise à jour

Pour mettre à jour Edge TTS, modifier la version épinglée dans `requirements.in`, régénérer `requirements.lock.txt` avec la procédure à hashes du dépôt, puis exécuter le build et les tests de routes. Tester une voix française représentative dans un environnement réseau avant publication. Pour le worker, mettre à jour ses dépendances dans `backend/voice_clone_service/requirements.in` et régénérer son propre fichier lock Linux CUDA séparément. Ne pas ajouter de secrets ni de clés API à l’interface, au dépôt ou au manifeste de déploiement.

## Références

- [Projet Edge TTS](https://github.com/rany2/edge-tts)
- [Fiche officielle du modèle Qwen3-TTS Base 0.6B](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base)
- [Projet Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS)

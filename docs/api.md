# MARCO-XMD Developer API

Version actuelle : `v1`

## Base URL

```text
https://votre-domaine-marco-xmd.example/api/v1
```

Toutes les requêtes publiques utilisent une clé API Bearer :

```http
Authorization: Bearer mx_live_...
Accept: application/json
```

Les clés sont indépendantes du projet qui les a créées. Elles restent toutefois limitées aux permissions et au quota enregistrés sur la clé.

## Services publiés

Cette documentation couvre uniquement les endpoints de la façade publique actuellement implémentés et testés : Marco Lyrics et Voice Studio. Les routes internes `/api/lyrics/*` et `/api/voice/*` ne doivent pas être utilisées comme API externe.

### GET `/api/v1/services`

Retourne le catalogue accessible avec la clé courante.

Réponse `200` :

```json
{
  "version": "v1",
  "services": [
    {
      "id": "lyrics",
      "permissions": ["lyrics:read"],
      "endpoints": ["lyrics.search"]
    }
  ]
}
```

Permission : `lyrics:read` ou `voice:read` selon les services retournés.

### GET `/api/v1/lyrics/search?q=...`

Recherche des paroles. Paramètre obligatoire : `q`. Paramètre facultatif : `refresh=true` pour ignorer le cache.

```bash
curl -G 'https://votre-domaine.example/api/v1/lyrics/search' \
  -H 'Authorization: Bearer mx_live_...' \
  --data-urlencode 'q=Stromae Alors on danse'
```

Réponse `200` :

```json
{
  "ok": true,
  "query": "Stromae Alors on danse",
  "lyrics": "...",
  "source": "lrclib",
  "video": null,
  "alternatives": [],
  "cached": false
}
```

Permission : `lyrics:read`.

### GET `/api/v1/voice/status`

Retourne la disponibilité de Voice Studio et les voix disponibles.

```bash
curl 'https://votre-domaine.example/api/v1/voice/status' \
  -H 'Authorization: Bearer mx_live_...'
```

Permission : `voice:read`.

### POST `/api/v1/voice/generate`

Génère un fichier audio. Corps JSON obligatoire : `text`, `voice`. Corps facultatif : `rate`, `pitch`, `volume`.

```json
{
  "text": "Bonjour depuis mon application.",
  "voice": "fr-FR-HenriNeural",
  "rate": "+0%",
  "pitch": "+0Hz",
  "volume": "+0%"
}
```

Réponse `200` :

```json
{
  "ok": true,
  "token": "…",
  "streamUrl": "/api/voice/stream?token=…",
  "downloadUrl": "/api/voice/download?token=…",
  "size": 12345,
  "provider": "edge-tts"
}
```

Permission : `voice:generate`.

## Exemples d’intégration

### JavaScript

```js
const response = await fetch(`${BASE_URL}/api/v1/lyrics/search?q=${encodeURIComponent(query)}`, {
  headers: { Authorization: `Bearer ${process.env.MARCO_XMD_API_KEY}` }
});
const payload = await response.json();
```

### Python

```python
import os
import requests

response = requests.get(
    "https://votre-domaine.example/api/v1/voice/status",
    headers={"Authorization": f"Bearer {os.environ['MARCO_XMD_API_KEY']}"},
    timeout=20,
)
response.raise_for_status()
print(response.json())
```

### PHP

```php
$ch = curl_init('https://votre-domaine.example/api/v1/lyrics/search?q=' . urlencode($query));
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . getenv('MARCO_XMD_API_KEY')],
]);
$payload = json_decode(curl_exec($ch), true);
curl_close($ch);
```

## Codes d’erreur

Les erreurs utilisent cette forme :

```json
{"error":{"code":"invalid_api_key","message":"Clé API absente, invalide ou révoquée."}}
```

Codes implémentés : `invalid_api_key` (`401`), `insufficient_permissions` (`403`), `invalid_request` (`400`), `not_found` (`404`), `quota_exceeded` (`429`), `service_unavailable` (`503`), `api_not_configured` (`503`) et `api_unavailable` (`503`).

## Quotas et journalisation

Chaque clé possède un quota quotidien configurable, par défaut `100` requêtes sur 24 heures. Chaque requête est journalisée avec la méthode, le chemin, le statut, la durée, un hash de l’adresse IP, l’agent utilisateur, la date et le propriétaire de la clé. La valeur brute d’une clé n’est jamais stockée : seul son hash SHA-256 est conservé.

Pour utiliser l’API publique en production, appliquer la migration `20261216100000_public_api_manager.sql` et configurer `SUPABASE_SERVICE_ROLE_KEY` uniquement dans l’environnement serveur. Ne jamais exposer cette variable au navigateur.

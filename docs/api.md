# MARCO-XMD Developer API

API REST publique versionnée pour les bots WhatsApp et Telegram, sites web, applications mobiles et backends HTTP.

## Base URL et authentification

```text
https://marco-xmd1.onrender.com/api/v1
```

Toutes les routes v1 exigent une clé créée dans **API Manager** :

```http
Authorization: Bearer mrc-ly-...
Accept: application/json
Content-Type: application/json
```

La clé est liée à un seul service et à une liste de permissions. La valeur brute n'est affichée qu'une fois lors de sa création et n'est jamais stockée : seul son hash SHA-256 est conservé.

## Catalogue

### `GET /services`

Retourne le catalogue des services et permissions publiés. Cette route exige également une clé active.

Services actuellement exposés :

| Service | Identifiant | Permissions |
|---|---|---|
| Marco Lyrics | `lyrics` | `lyrics:read` |
| Voice Studio | `voice` | `voice:read`, `voice:generate` |
| Video Downloader | `video_downloader` | `video:info`, `video:download`, `video:status` |
| Porn Downloader | `porn_downloader` | `porn:info`, `porn:download`, `porn:status` |

## Marco Lyrics

### `GET /lyrics/search?q=...&refresh=true`

`q` est obligatoire. `refresh` est facultatif et vaut `false` par défaut. Permission : `lyrics:read`.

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

## Voice Studio

### `GET /voice/status`

Retourne la disponibilité Edge TTS et les voix. Permission : `voice:read`.

### `POST /voice/generate`

Corps obligatoire : `text`, `voice`. Corps facultatif : `rate` (`+0%`), `pitch` (`+0Hz`), `volume` (`+0%`). Permission : `voice:generate`.

```json
{"text":"Bonjour depuis mon application.","voice":"fr-FR-HenriNeural"}
```

La réponse contient `token`, `streamUrl` et `downloadUrl`. Ces URLs sont les routes audio historiques du serveur et peuvent être utilisées après génération :

```json
{"ok":true,"token":"...","streamUrl":"/api/voice/stream?token=...","downloadUrl":"/api/voice/download?token=...","size":12345,"provider":"edge-tts"}
```

## Video Downloader

Les routes `video/*` refusent PornHub : une clé Porn Downloader est obligatoire pour cette plateforme.

### `POST /video/info`

Corps : `{"url":"https://..."}`. Permission : `video:info`.

### `POST /video/download`

Corps : `url` obligatoire et `format` facultatif (`auto`, `1080`, `720`, `mp3`). Réponse `202` : `{"ok":true,"jobId":"..."}`. Permission : `video:download`.

### `GET /video/status/:jobId` et `GET /video/progress/:jobId`

Retourne l'état, le pourcentage, l'ETA et les URLs lorsqu'elles sont disponibles. Permission : `video:status`.

### `GET /video/stream/:jobId` et `GET /video/save/:jobId`

Diffuse ou télécharge le fichier terminé. Ces routes restent protégées par Bearer et exigent `video:download`.

## Porn Downloader

Le service Porn Downloader accepte **uniquement PornHub**. Toute autre plateforme est refusée, même avec une clé valide.

### `POST /porn/info`

Corps : `{"url":"https://www.pornhub.com/view_video.php?viewkey=..."}`. Permission : `porn:info`.

### `POST /porn/download`

Corps : `url` obligatoire et `format` facultatif (`auto`, `1080`, `720`, `mp3`). Réponse `202` avec `jobId`. Permission : `porn:download`.

### `GET /porn/status/:jobId` et `GET /porn/progress/:jobId`

Retourne l'état de la tâche PornHub. Permission : `porn:status`.

### `GET /porn/stream/:jobId` et `GET /porn/save/:jobId`

Diffuse ou télécharge le fichier terminé. Bearer et `porn:download` sont obligatoires.

## Quotas et limites

Chaque clé possède un quota quotidien individuel, consommé atomiquement par jour calendaire **UTC**. La valeur par défaut est 100 requêtes et peut être configurée entre 1 et 100 000 dans API Manager. Une limite supplémentaire de 60 requêtes par minute et par clé est appliquée en mémoire par instance.

Les clés peuvent être expirées, révoquées ou pivotées. La rotation crée une nouvelle clé puis révoque l'ancienne. Les requêtes sont journalisées avec méthode, chemin, code HTTP, durée, date, hash IP et agent utilisateur ; la clé brute n'apparaît ni dans les logs ni dans la base.

## Erreurs

Toutes les erreurs ont cette forme :

```json
{"error":{"code":"insufficient_permissions","message":"La permission video:download est requise."}}
```

Codes courants : `invalid_api_key` (401), `api_key_revoked` (401), `api_key_expired` (401), `wrong_service` (403), `platform_not_allowed` (403), `insufficient_permissions` (403), `invalid_request` (400), `not_found` (404), `rate_limited` (429), `quota_exceeded` (429), `api_unavailable` (503), `api_not_configured` (503).

## Exemples d'intégration

### JavaScript

```js
const base = 'https://marco-xmd1.onrender.com/api/v1';
const response = await fetch(`${base}/lyrics/search?q=${encodeURIComponent('Alors on danse')}`, {
  headers: { Authorization: `Bearer ${process.env.MARCO_XMD_API_KEY}` }
});
if (!response.ok) throw new Error((await response.json()).error.message);
console.log(await response.json());
```

### Python

```python
import os, requests
r = requests.get(
    'https://marco-xmd1.onrender.com/api/v1/voice/status',
    headers={'Authorization': f"Bearer {os.environ['MARCO_XMD_API_KEY']}"},
    timeout=20,
)
r.raise_for_status()
print(r.json())
```

### PHP

```php
$url = 'https://marco-xmd1.onrender.com/api/v1/lyrics/search?q=' . urlencode($query);
$ch = curl_init($url);
curl_setopt_array($ch, [
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . getenv('MARCO_XMD_API_KEY')]
]);
$data = json_decode(curl_exec($ch), true);
curl_close($ch);
```

Les routes internes `/api/lyrics/*`, `/api/video/*` et `/api/voice/*` ne constituent pas l'API développeur : utilisez uniquement `/api/v1/*`.

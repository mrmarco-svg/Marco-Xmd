// backend/video_downloader/lib/mzoutiClient.js
// Client serveur-à-serveur vers MZOUTI Media (backend interne).
// MARCO-XMD V2 est le seul point d'accès public : ce client n'est appelé
// que depuis le backend, jamais depuis le frontend. Le secret
// MEDIA_INTERNAL_API_KEY ne quitte jamais le serveur.
const fs = require('fs');
const path = require('path');

const DEFAULT_BASE_URL = 'https://mzouti-media-production.up.railway.app';
const INFO_TIMEOUT_MS = Number(process.env.MEDIA_INFO_TIMEOUT_MS || 60000);
const DOWNLOAD_TIMEOUT_MS = Number(process.env.MEDIA_DOWNLOAD_TIMEOUT_MS || 15 * 60 * 1000);
const MAX_REMOTE_BYTES = Number(process.env.MEDIA_MAX_BYTES || 1024 * 1024 * 1024);

function getConfig() {
    const baseUrl = String(process.env.MEDIA_INTERNAL_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
    const apiKey = String(process.env.MEDIA_INTERNAL_API_KEY || '');
    return { baseUrl, apiKey };
}

function isConfigured() {
    const { apiKey } = getConfig();
    return apiKey.length >= 16;
}

function notConfiguredError() {
    const error = new Error('Le service média interne n’est pas configuré (MEDIA_INTERNAL_API_KEY manquante).');
    error.status = 503;
    error.code = 'MEDIA_NOT_CONFIGURED';
    return error;
}

function mediaError(status, code, message) {
    const error = new Error(message);
    error.status = status;
    error.code = code;
    return error;
}

function mapRemoteError(status, payload) {
    const code = payload?.error?.code || '';
    const remoteMessage = payload?.error?.message || '';
    if (status === 401 || status === 403) {
        return mediaError(503, 'MEDIA_AUTH_FAILED', 'Le service média interne a refusé l’authentification. Vérifiez la configuration serveur.');
    }
    if (status === 400 && code === 'INVALID_YOUTUBE_URL') {
        return mediaError(400, 'INVALID_YOUTUBE_URL', 'URL YouTube invalide.');
    }
    if (status === 400 && code === 'RIGHTS_NOT_CONFIRMED') {
        return mediaError(400, 'RIGHTS_NOT_CONFIRMED', 'La confirmation explicite des droits est requise.');
    }
    if (status === 400 && code === 'INVALID_FORMAT') {
        return mediaError(400, 'INVALID_FORMAT', 'Format non pris en charge par le service média.');
    }
    if (status === 429) {
        return mediaError(429, 'MEDIA_BUSY', 'Le service média est occupé. Réessayez dans quelques instants.');
    }
    if (status === 413) {
        return mediaError(413, 'MEDIA_TOO_LARGE', 'Le fichier dépasse la taille maximale autorisée.');
    }
    if (status === 504) {
        return mediaError(504, 'MEDIA_TIMEOUT', 'Le service média a dépassé le délai autorisé.');
    }
    return mediaError(502, 'MEDIA_UPSTREAM_ERROR', remoteMessage && status < 500 ? remoteMessage : 'Le service média interne a renvoyé une erreur.');
}

async function requestJson(routePath, body, timeoutMs) {
    const { baseUrl, apiKey } = getConfig();
    if (!isConfigured()) throw notConfiguredError();
    let response;
    try {
        response = await fetch(`${baseUrl}${routePath}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (error) {
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
            throw mediaError(504, 'MEDIA_TIMEOUT', 'Le service média interne n’a pas répondu dans le délai imparti.');
        }
        throw mediaError(502, 'MEDIA_UNAVAILABLE', 'Le service média interne est injoignable.');
    }
    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok) throw mapRemoteError(response.status, payload);
    return payload;
}

async function fetchYouTubeInfo(url) {
    const payload = await requestJson('/internal/v1/youtube/info', { url }, INFO_TIMEOUT_MS);
    const data = payload?.data;
    if (!data || typeof data !== 'object') {
        throw mediaError(502, 'MEDIA_INVALID_RESPONSE', 'Réponse du service média illisible.');
    }
    return data;
}

// Télécharge le fichier depuis MZOUTI Media et l'écrit dans targetDir
// (même stockage temporaire que les autres plateformes : tmp/<jobId>/).
// Retourne { fileName, size }. Ne journalise jamais le secret.
async function downloadYouTubeToDir({ url, format, rightsConfirmed, targetDir, signal }) {
    const { baseUrl, apiKey } = getConfig();
    if (!isConfigured()) throw notConfiguredError();
    if (rightsConfirmed !== true) {
        throw mediaError(400, 'RIGHTS_NOT_CONFIRMED', 'La confirmation explicite des droits est requise avant le téléchargement.');
    }
    const remoteFormat = format === 'mp3' ? 'mp3' : 'mp4';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', onAbort, { once: true });
    }
    let response;
    try {
        response = await fetch(`${baseUrl}/internal/v1/youtube/download`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`
            },
            body: JSON.stringify({ url, format: remoteFormat, rights_confirmed: true }),
            signal: controller.signal
        });
    } catch (error) {
        clearTimeout(timer);
        if (signal?.aborted) throw mediaError(499, 'DOWNLOAD_CANCELED', 'Téléchargement annulé.');
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
            throw mediaError(504, 'MEDIA_TIMEOUT', 'Le service média interne a dépassé le délai autorisé.');
        }
        throw mediaError(502, 'MEDIA_UNAVAILABLE', 'Le service média interne est injoignable.');
    }
    if (!response.ok) {
        clearTimeout(timer);
        if (signal) signal.removeEventListener?.('abort', onAbort);
        let payload = null;
        try { payload = await response.json(); } catch { payload = null; }
        throw mapRemoteError(response.status, payload);
    }
    const fileName = `media.${remoteFormat}`;
    const filePath = path.join(targetDir, fileName);
    const writeStream = fs.createWriteStream(filePath);
    let written = 0;
    try {
        const reader = response.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            written += value.byteLength;
            if (written > MAX_REMOTE_BYTES) {
                controller.abort();
                throw mediaError(413, 'MEDIA_TOO_LARGE', 'Le fichier dépasse la taille maximale autorisée.');
            }
            if (!writeStream.write(Buffer.from(value))) {
                await new Promise((resolve) => writeStream.once('drain', resolve));
            }
        }
        await new Promise((resolve, reject) => {
            writeStream.end((error) => (error ? reject(error) : resolve()));
        });
    } catch (error) {
        try { writeStream.destroy(); } catch {}
        try { fs.rmSync(filePath, { force: true }); } catch {}
        if (signal?.aborted) throw mediaError(499, 'DOWNLOAD_CANCELED', 'Téléchargement annulé.');
        if (error?.status) throw error;
        if (error?.name === 'AbortError') throw mediaError(504, 'MEDIA_TIMEOUT', 'Le téléchargement a été interrompu (délai dépassé).');
        throw mediaError(502, 'MEDIA_DOWNLOAD_FAILED', 'La récupération du fichier depuis le service média a échoué.');
    } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener?.('abort', onAbort);
    }
    if (written === 0) {
        try { fs.rmSync(filePath, { force: true }); } catch {}
        throw mediaError(502, 'MEDIA_INVALID_RESPONSE', 'Le service média a renvoyé un fichier vide.');
    }
    return { fileName, size: written };
}

module.exports = {
    getConfig,
    isConfigured,
    fetchYouTubeInfo,
    downloadYouTubeToDir,
    _test: { INFO_TIMEOUT_MS, DOWNLOAD_TIMEOUT_MS, MAX_REMOTE_BYTES, mapRemoteError }
};

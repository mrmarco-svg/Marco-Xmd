// API MarcoVoice Creator : Edge TTS sans clé et proxy vers un worker Qwen privé optionnel.
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const tts = require('./lib/tts');

const router = express.Router();
const VOICES = [
    { id: 'fr-FR-HenriNeural', name: 'Henri · France' },
    { id: 'fr-FR-RemyMultilingualNeural', name: 'Rémy · France · multilingue' },
    { id: 'fr-FR-DeniseNeural', name: 'Denise · France' },
    { id: 'fr-FR-VivienneMultilingualNeural', name: 'Vivienne · France · multilingue' },
    { id: 'fr-FR-EloiseNeural', name: 'Éloïse · France' },
    { id: 'fr-FR-ClaudeNeural', name: 'Claude · France' },
    { id: 'fr-FR-YvesNeural', name: 'Yves · France' },
    { id: 'fr-FR-JacquelineNeural', name: 'Jacqueline · France' },
    { id: 'fr-FR-JeromeNeural', name: 'Jérôme · France' },
    { id: 'fr-FR-MauriceNeural', name: 'Maurice · France' },
    { id: 'fr-CA-SylvieNeural', name: 'Sylvie · Canada' },
    { id: 'fr-CA-AntoineNeural', name: 'Antoine · Canada' },
    { id: 'fr-CA-JeanNeural', name: 'Jean · Canada' },
    { id: 'fr-CA-ThierryNeural', name: 'Thierry · Canada' },
    { id: 'fr-BE-CharlineNeural', name: 'Charline · Belgique' },
    { id: 'fr-BE-GerardNeural', name: 'Gérard · Belgique' },
    { id: 'fr-CH-ArianeNeural', name: 'Ariane · Suisse' },
    { id: 'fr-CH-FabriceNeural', name: 'Fabrice · Suisse' }
];

function getAudioFile(token, res, format = 'mp3') {
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/i.test(token)) {
        res.status(400).end('token invalide');
        return null;
    }
    if (format !== 'mp3' && format !== 'wav') {
        res.status(400).end('format invalide');
        return null;
    }
    const filePath = path.join(tts.OUTPUT_DIR, `${token}.${format}`);
    try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile() || stat.size === 0) {
            res.status(404).end('Not found');
            return null;
        }
        return { filePath, stat };
    } catch (error) {
        if (error.code === 'ENOENT') res.status(404).end('Not found');
        else res.status(500).end('Erreur de lecture audio');
        return null;
    }
}

function validAdjustment(value, pattern, min, max) {
    if (typeof value !== 'string' || !pattern.test(value)) return false;
    const numericValue = Number.parseInt(value, 10);
    return numericValue >= min && numericValue <= max;
}

function configuredCloneUrl() {
    const value = process.env.VOICE_CLONE_URL;
    if (!value) return null;
    try {
        const parsed = new URL(value);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return parsed.toString().replace(/\/$/, '');
    } catch {
        return null;
    }
}

async function cloneWorkerStatus() {
    const baseUrl = configuredCloneUrl();
    if (!baseUrl) return { available: false, configured: Boolean(process.env.VOICE_CLONE_URL) };
    try {
        const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(5_000) });
        const body = await response.json();
        return { available: response.ok && body.ready === true, configured: true };
    } catch {
        return { available: false, configured: true };
    }
}

router.get('/api/voice/status', async (req, res) => {
    const status = await tts.getStatus();
    res.set('Cache-Control', 'no-store');
    return res.json({ available: status.available, provider: 'edge-tts', voices: VOICES });
});

router.get('/api/voice/clone/status', async (req, res) => {
    const status = await cloneWorkerStatus();
    res.set('Cache-Control', 'no-store');
    return res.json({ available: status.available, configured: status.configured, provider: 'qwen3-tts' });
});

router.post('/api/voice/clone', express.raw({ type: 'multipart/form-data', limit: '16mb' }), async (req, res) => {
    const contentType = req.get('content-type') || '';
    if (!/^multipart\/form-data;\s*boundary=/i.test(contentType) || !Buffer.isBuffer(req.body)) {
        return res.status(400).json({ error: 'Envoyez un enregistrement WAV dans un formulaire multipart.' });
    }
    const baseUrl = configuredCloneUrl();
    if (!baseUrl) return res.status(503).json({ error: 'Le service privé de clonage vocal n’est pas configuré.' });

    try {
        const response = await fetch(`${baseUrl}/v1/clone`, {
            method: 'POST',
            headers: { 'content-type': contentType },
            body: req.body,
            signal: AbortSignal.timeout(180_000)
        });
        if (!response.ok) {
            const errorBody = await response.json().catch(() => ({}));
            const isClientError = response.status >= 400 && response.status < 500;
            const clientMessage = isClientError
                ? String(errorBody.detail || 'Vérifiez le texte, la transcription et le fichier WAV.')
                : 'Le moteur de clonage a échoué. Réessayez plus tard.';
            return res.status(isClientError ? response.status : 502).json({ error: clientMessage.slice(0, 240) });
        }
        if (!/^audio\/wav(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
            return res.status(502).json({ error: 'Le moteur de clonage a renvoyé un format inattendu.' });
        }
        const wav = Buffer.from(await response.arrayBuffer());
        if (wav.length < 44 || wav.length > 50 * 1024 * 1024
            || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
            return res.status(502).json({ error: 'Le fichier audio généré est invalide.' });
        }
        const token = crypto.randomBytes(16).toString('hex');
        await fs.promises.writeFile(path.join(tts.OUTPUT_DIR, `${token}.wav`), wav, { flag: 'wx', mode: 0o600 });
        res.set('Cache-Control', 'no-store');
        return res.json({
            ok: true,
            token,
            streamUrl: `/api/voice/stream?token=${token}&format=wav`,
            downloadUrl: `/api/voice/download?token=${token}&format=wav`,
            size: wav.length,
            provider: 'qwen3-tts'
        });
    } catch (error) {
        console.error('[MarcoVoice] Worker de clonage indisponible :', error.name || 'Error');
        if (error.name === 'TimeoutError') {
            return res.status(504).json({ error: 'Le clonage vocal a dépassé le délai autorisé.' });
        }
        return res.status(502).json({ error: 'Le moteur de clonage vocal est indisponible.' });
    }
});

router.post('/api/voice/generer', async (req, res) => {
    const { text, voice, rate = '+0%', pitch = '+0Hz', volume = '+0%' } = req.body || {};
    if (typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'Veuillez saisir un texte à convertir.' });
    }
    if (text.length > tts.MAX_TEXT_LENGTH) {
        return res.status(413).json({ error: `Le texte ne peut pas dépasser ${tts.MAX_TEXT_LENGTH} caractères.` });
    }
    if (!validAdjustment(rate, /^[+-]?\d{1,3}%$/, -50, 100)
        || !validAdjustment(pitch, /^[+-]?\d{1,2}Hz$/i, -50, 50)
        || !validAdjustment(volume, /^[+-]?\d{1,2}%$/, -50, 50)) {
        return res.status(400).json({ error: 'Vitesse, hauteur ou volume hors limites.' });
    }
    const selectedVoice = VOICES.find(item => item.id === voice)?.id;
    if (!selectedVoice) return res.status(400).json({ error: 'Choisissez une voix disponible.' });

    const status = await tts.getStatus();
    if (!status.available) {
        return res.status(503).json({ error: 'Le moteur vocal Edge TTS n’est pas installé sur le serveur.' });
    }

    try {
        console.log(`[MarcoVoice] Génération ${selectedVoice} · ${text.length} caractères.`);
        const result = await tts.generate({ text: text.trim(), voice: selectedVoice, rate, pitch, volume });
        res.set('Cache-Control', 'no-store');
        return res.json({
            ok: true,
            token: result.token,
            streamUrl: `/api/voice/stream?token=${result.token}`,
            downloadUrl: `/api/voice/download?token=${result.token}`,
            size: result.size,
            provider: 'edge-tts'
        });
    } catch (error) {
        console.error('[MarcoVoice] Génération échouée :', error.message);
        if (error.code === 'TTS_ENGINE_UNAVAILABLE') {
            return res.status(503).json({ error: 'Le moteur vocal est indisponible sur le serveur.' });
        }
        if (error.code === 'TTS_TIMEOUT') {
            return res.status(504).json({ error: 'La génération a dépassé le délai autorisé.' });
        }
        return res.status(502).json({ error: 'La synthèse vocale a échoué. Réessayez avec un texte plus court.' });
    }
});

router.get('/api/voice/stream', (req, res) => {
    const format = req.query.format || 'mp3';
    const audio = getAudioFile(req.query.token, res, format);
    if (!audio) return;
    const { filePath, stat } = audio;
    const range = req.headers.range;
    res.set({
        'Accept-Ranges': 'bytes',
        'Content-Type': format === 'wav' ? 'audio/wav' : 'audio/mpeg',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff'
    });
    if (!range) {
        res.set('Content-Length', stat.size);
        return fs.createReadStream(filePath).pipe(res);
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) {
        res.set('Content-Range', `bytes */${stat.size}`);
        return res.status(416).end();
    }
    let start;
    let end;
    if (!match[1]) {
        const suffixLength = Number(match[2]);
        if (!suffixLength) {
            res.set('Content-Range', `bytes */${stat.size}`);
            return res.status(416).end();
        }
        start = Math.max(0, stat.size - suffixLength);
        end = stat.size - 1;
    } else {
        start = Number(match[1]);
        end = match[2] ? Number(match[2]) : stat.size - 1;
        end = Math.min(end, stat.size - 1);
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= stat.size || start > end) {
        res.set('Content-Range', `bytes */${stat.size}`);
        return res.status(416).end();
    }
    res.status(206).set({
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': end - start + 1
    });
    return fs.createReadStream(filePath, { start, end }).pipe(res);
});

router.get('/api/voice/download', (req, res) => {
    const format = req.query.format || 'mp3';
    const audio = getAudioFile(req.query.token, res, format);
    if (!audio) return;
    res.set({
        'Content-Length': audio.stat.size,
        'Content-Type': format === 'wav' ? 'audio/wav' : 'audio/mpeg',
        'Content-Disposition': `attachment; filename="marco_voice_${Date.now()}.${format}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff'
    });
    return fs.createReadStream(audio.filePath).pipe(res);
});

router.delete('/api/voice/:token', async (req, res) => {
    const ok = await tts.removeByToken(req.params.token);
    return res.json({ ok });
});

const cleanupTimer = setInterval(() => { void tts.cleanup(30 * 60 * 1000); }, 5 * 60 * 1000);
cleanupTimer.unref();

module.exports = router;
module.exports._voices = VOICES;

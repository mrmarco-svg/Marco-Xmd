// Adaptateur Edge TTS : synthèse audio sans clé API applicative.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const OUTPUT_DIR = path.join(__dirname, '..', 'tmp');
const TTS_COMMAND = process.env.EDGE_TTS_BIN || 'edge-tts';
const CHECK_TIMEOUT_MS = 5_000;
const GENERATE_TIMEOUT_MS = 180_000;
const MAX_TEXT_LENGTH = 5_000;

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function run(command, args, timeoutMs) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let stderr = '';
        let child;
        const finish = (error, result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) reject(error);
            else resolve(result);
        };

        const timer = setTimeout(() => {
            const error = new Error('Délai maximal du moteur vocal dépassé.');
            error.code = 'TTS_TIMEOUT';
            child?.kill('SIGKILL');
            finish(error);
        }, timeoutMs);

        try {
            child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
        } catch (error) {
            finish(error);
            return;
        }
        child.stderr.on('data', chunk => {
            if (stderr.length < 8_192) stderr += chunk.toString().slice(0, 8_192 - stderr.length);
        });
        child.once('error', error => {
            if (error.code === 'ENOENT') error.code = 'TTS_ENGINE_UNAVAILABLE';
            finish(error);
        });
        child.once('close', code => {
            if (code === 0) finish(null);
            else {
                const error = new Error(stderr.trim() || `edge-tts a terminé avec le code ${code}.`);
                error.code = 'TTS_GENERATION_FAILED';
                finish(error);
            }
        });
    });
}

// Vérifie uniquement la présence du moteur, sans générer d’audio ni appeler le réseau.
async function check() {
    try {
        await run(TTS_COMMAND, ['--help'], CHECK_TIMEOUT_MS);
        return true;
    } catch {
        return false;
    }
}

async function getStatus() {
    return { available: await check(), provider: 'edge-tts' };
}

function validateText(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Texte vide');
    if (text.length > MAX_TEXT_LENGTH) {
        const error = new Error(`Le texte ne peut pas dépasser ${MAX_TEXT_LENGTH} caractères.`);
        error.code = 'TTS_TEXT_TOO_LONG';
        throw error;
    }
}

function validateAdjustment(value, pattern, name, min, max) {
    if (typeof value !== 'string' || !pattern.test(value)) {
        throw new Error(`Réglage ${name} invalide.`);
    }
    const numericValue = Number.parseInt(value, 10);
    if (numericValue < min || numericValue > max) {
        throw new Error(`Réglage ${name} hors limites.`);
    }
}

/** Génère un MP3 temporaire et renvoie son jeton ainsi que ses métadonnées. */
async function generate({
    text,
    voice = 'fr-FR-HenriNeural',
    rate = '+0%',
    pitch = '+0Hz',
    volume = '+0%'
} = {}) {
    validateText(text);
    validateAdjustment(rate, /^[+-]?(?:\d{1,3})%$/, 'vitesse', -50, 100);
    validateAdjustment(pitch, /^[+-]?(?:\d{1,2})Hz$/i, 'hauteur', -50, 50);
    validateAdjustment(volume, /^[+-]?(?:\d{1,2})%$/, 'volume', -50, 50);
    if (typeof voice !== 'string' || !/^[a-z]{2}-[A-Z]{2}-[A-Za-z0-9]+$/.test(voice)) {
        throw new Error('Voix invalide.');
    }

    const token = crypto.randomBytes(16).toString('hex');
    const filename = `${token}.mp3`;
    const outputPath = path.join(OUTPUT_DIR, filename);
    const args = [
        '--text', text.trim(),
        '--voice', voice,
        '--rate', rate,
        '--pitch', pitch,
        '--volume', volume,
        '--write-media', outputPath
    ];

    try {
        await run(TTS_COMMAND, args, GENERATE_TIMEOUT_MS);
        const stat = await fs.promises.stat(outputPath);
        if (!stat.isFile() || stat.size === 0) throw new Error('Le moteur vocal n’a pas produit de fichier audio.');
        return { token, filename, path: outputPath, size: stat.size };
    } catch (error) {
        await fs.promises.unlink(outputPath).catch(() => {});
        throw error;
    }
}

function isValidToken(token) {
    return typeof token === 'string' && /^[a-f0-9]{32}$/i.test(token);
}

async function removeByToken(token) {
    if (!isValidToken(token)) return false;
    try {
        await Promise.all(['mp3', 'wav'].map(async extension => {
            try {
                await fs.promises.unlink(path.join(OUTPUT_DIR, `${token}.${extension}`));
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
            }
        }));
        return true;
    } catch {
        return false;
    }
}

async function cleanup(maxAgeMs = 30 * 60 * 1000) {
    const now = Date.now();
    let count = 0;
    let files;
    try {
        files = await fs.promises.readdir(OUTPUT_DIR, { withFileTypes: true });
    } catch (error) {
        console.error('[TTS] Impossible de lire le dossier temporaire :', error.message);
        return 0;
    }
    for (const file of files) {
        if (!file.isFile() || !/^[a-f0-9]{32}\.(?:mp3|wav)$/i.test(file.name)) continue;
        const fullPath = path.join(OUTPUT_DIR, file.name);
        try {
            const stat = await fs.promises.stat(fullPath);
            if (now - stat.mtimeMs > maxAgeMs) {
                await fs.promises.unlink(fullPath);
                count++;
            }
        } catch (error) {
            if (error.code !== 'ENOENT') console.error('[TTS] Nettoyage impossible :', error.message);
        }
    }
    if (count) console.log(`[TTS] ${count} fichier(s) audio temporaire(s) supprimé(s).`);
    return count;
}

module.exports = { check, getStatus, generate, removeByToken, cleanup, OUTPUT_DIR, MAX_TEXT_LENGTH };

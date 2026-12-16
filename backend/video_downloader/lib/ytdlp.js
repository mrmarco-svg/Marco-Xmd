const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const OUTPUT_DIR = path.join(__dirname, '..', 'tmp');
const LEGACY_COOKIES_FILE = path.join(__dirname, '..', 'cookies.txt');
const COOKIE_TMP_DIR = path.join(os.tmpdir(), 'marco-xmd-ytdlp-cookies');

if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true, mode: 0o700 });

function isNetscapeCookieFile(content) {
    const lines = String(content).split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim());
    if (!lines.length) return false;
    const dataLines = lines.filter((line) => !line.startsWith('#'));
    return dataLines.length > 0 && dataLines.every((line) => line.split('\t').length >= 7);
}

function decodeCookiesB64(value) {
    const normalized = String(value || '').replace(/\s+/g, '');
    if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1) {
        throw new Error('YOUTUBE_COOKIES_B64 invalide.');
    }
    const content = Buffer.from(normalized, 'base64').toString('utf8');
    if (!isNetscapeCookieFile(content)) throw new Error('Format de cookies YouTube invalide.');
    return content;
}

function readCookieSource() {
    if (process.env.YOUTUBE_COOKIES_B64) return decodeCookiesB64(process.env.YOUTUBE_COOKIES_B64);
    if (fs.existsSync(LEGACY_COOKIES_FILE)) {
        const content = fs.readFileSync(LEGACY_COOKIES_FILE, 'utf8');
        if (!isNetscapeCookieFile(content)) throw new Error('Format du fichier cookies YouTube invalide.');
        return content;
    }
    return null;
}

/**
 * Prépare une copie privée par processus yt-dlp.
 * Le fichier partagé historique n'est jamais transmis directement à yt-dlp.
 */
function prepareCookiesFile() {
    const content = readCookieSource();
    if (!content) return null;
    fs.mkdirSync(COOKIE_TMP_DIR, { recursive: true, mode: 0o700 });
    const filePath = path.join(COOKIE_TMP_DIR, `${process.pid}-${crypto.randomUUID()}.txt`);
    const fd = fs.openSync(filePath, 'wx', 0o600);
    try {
        fs.writeFileSync(fd, content, { encoding: 'utf8' });
    } finally {
        fs.closeSync(fd);
    }
    return {
        path: filePath,
        cleanup() { try { fs.rmSync(filePath, { force: true }); } catch {} }
    };
}

// Compatibilité avec l'ancien appel au démarrage : vérifie seulement la source,
// sans écrire de cookies persistants ni afficher leur contenu.
function ensureCookies() {
    try { return Boolean(readCookieSource()); } catch { return false; }
}

const YTDLP = 'yt-dlp';

function findFfmpeg() {
    const which = spawnSync('which', ['ffmpeg'], { encoding: 'utf8' });
    if (which.status === 0 && which.stdout.trim()) return which.stdout.trim();
    for (const p of ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg']) if (fs.existsSync(p)) return p;
    return 'ffmpeg';
}

function detectJsRuntime() {
    try { if (spawnSync('deno', ['--version'], { stdio: 'ignore' }).status === 0) return 'deno'; } catch {}
    return 'node';
}

const FFMPEG = findFfmpeg();
const JS_RUNTIME = detectJsRuntime();

function check() {
    return new Promise((resolve) => {
        const p = spawn(YTDLP, ['--version']);
        p.on('close', (code) => resolve(code === 0));
        p.on('error', () => resolve(false));
    });
}

function getInfo(url) {
    return new Promise((resolve, reject) => {
        let cookies;
        try { cookies = prepareCookiesFile(); } catch (error) { reject(error); return; }
        const args = ['-J', '--no-playlist', '--no-warnings', '--js-runtimes', JS_RUNTIME];
        if (cookies) args.push('--cookies', cookies.path);
        args.push('--ffmpeg-location', FFMPEG, url);
        const yt = spawn(YTDLP, args);
        let out = '', err = '';
        yt.stdout.on('data', (d) => { out += d.toString(); });
        yt.stderr.on('data', (d) => { err += d.toString(); });
        yt.on('error', (e) => { cookies?.cleanup(); reject(new Error(`yt-dlp introuvable (${YTDLP}) : ${e.message}`)); });
        yt.on('close', (code) => {
            cookies?.cleanup();
            if (code !== 0) return reject(new Error(err.trim() || `yt-dlp code ${code}`));
            try { resolve(JSON.parse(out)); } catch { reject(new Error('Réponse JSON invalide')); }
        });
    });
}

function download({ url, formatArgs, token }) {
    return new Promise((resolve, reject) => {
        let cookies;
        try { cookies = prepareCookiesFile(); } catch (error) { reject(error); return; }
        const outTpl = path.join(OUTPUT_DIR, `${token}.%(ext)s`);
        const args = [...formatArgs, '--js-runtimes', JS_RUNTIME];
        if (cookies) args.push('--cookies', cookies.path);
        args.push('--ffmpeg-location', FFMPEG, '--no-playlist', '-o', outTpl, url);
        const before = new Set(fs.readdirSync(OUTPUT_DIR));
        const proc = spawn(YTDLP, args);
        proc.stdout.on('data', (d) => process.stdout.write(d));
        proc.stderr.on('data', (d) => process.stderr.write(d));
        proc.on('error', (e) => { cookies?.cleanup(); reject(new Error(`Erreur spawn yt-dlp : ${e.message}`)); });
        proc.on('close', (code) => {
            cookies?.cleanup();
            if (code !== 0) return reject(new Error(`yt-dlp a échoué (code ${code})`));
            const created = fs.readdirSync(OUTPUT_DIR).find((f) => !before.has(f) && f.startsWith(token));
            if (!created) return reject(new Error('Fichier non créé'));
            const fullPath = path.join(OUTPUT_DIR, created);
            const stat = fs.statSync(fullPath);
            resolve({ token, filename: created, path: fullPath, size: stat.size, ext: path.extname(created).slice(1) });
        });
    });
}

function removeByToken(token) {
    try {
        const safe = String(token).replace(/[^a-f0-9]/gi, '');
        fs.readdirSync(OUTPUT_DIR).filter((f) => f.startsWith(safe)).forEach((f) => fs.unlinkSync(path.join(OUTPUT_DIR, f)));
        return true;
    } catch { return false; }
}

function cleanup(maxAgeMs = 30 * 60 * 1000) {
    try {
        const now = Date.now();
        fs.readdirSync(OUTPUT_DIR).forEach((f) => {
            const full = path.join(OUTPUT_DIR, f);
            try { if (now - fs.statSync(full).mtimeMs > maxAgeMs) fs.unlinkSync(full); } catch {}
        });
    } catch {}
}

module.exports = {
    check, getInfo, download, removeByToken, cleanup,
    OUTPUT_DIR, COOKIES_FILE: LEGACY_COOKIES_FILE, COOKIE_TMP_DIR, JS_RUNTIME, YTDLP, FFMPEG,
    ensureCookies, prepareCookiesFile, isNetscapeCookieFile, decodeCookiesB64
};

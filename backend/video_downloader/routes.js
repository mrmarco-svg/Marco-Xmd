// backend/video_downloader/routes.js — API Video Downloader (jobs + SSE)
// Le module reste monté par backend/server.js dans le service Render principal.
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const pornPlatforms = require('../porn_downloader/platforms');
const { prepareCookiesFile } = require('./lib/ytdlp');
const mzouti = require('./lib/mzoutiClient');

const router = express.Router();
const YTDLP = 'yt-dlp';
const DOWNLOAD_DIR = path.join(__dirname, 'tmp');
const MAX_FILE_SIZE = 1024 * 1024 * 1024; // 1 GiB
const MAX_DURATION_SECONDS = 2 * 60 * 60;
const MAX_ACTIVE_JOBS = 2;
const MAX_ACTIVE_JOBS_PER_IP = 1;
const JOB_TTL_MS = 60 * 60 * 1000;
const JOB_TIMEOUT_MS = 30 * 60 * 1000;
const INFO_TIMEOUT_MS = 60 * 1000;
const PROGRESS_RE = /PROGRESS:\s*([\d.]+)%\|([^|]*)\|([^|]*)\|([^|]*)/;

if (!fs.existsSync(DOWNLOAD_DIR)) fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

const jobs = new Map();
const PLUGINS = [];
const pluginsDir = path.join(__dirname, 'plugins');
if (fs.existsSync(pluginsDir)) {
    for (const file of fs.readdirSync(pluginsDir).filter((name) => name.endsWith('.js'))) {
        PLUGINS.push(require(path.join(pluginsDir, file)));
    }
}

const HOSTS = {
    youtube: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
    tiktok: ['tiktok.com', 'vm.tiktok.com'],
    instagram: ['instagram.com', 'instagr.am'],
    facebook: ['facebook.com', 'fb.watch'],
    twitter: ['twitter.com', 'x.com'],
    ...pornPlatforms
};

function fmtDuration(sec) {
    if (!Number.isFinite(Number(sec))) return '—';
    const value = Math.max(0, Math.floor(Number(sec)));
    const s = value % 60;
    const m = Math.floor(value / 60) % 60;
    const h = Math.floor(value / 3600);
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function fmtViews(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
    return String(n);
}

function hostnameMatches(hostname, domain) {
    return hostname === domain || hostname.endsWith(`.${domain}`);
}

function parseSupportedUrl(value) {
    let parsed;
    try {
        parsed = new URL(String(value));
    } catch {
        throw new Error('URL invalide. Utilisez un lien HTTPS public.');
    }
    if (parsed.protocol !== 'https:') throw new Error('Seuls les liens HTTPS sont autorisés.');
    if (parsed.username || parsed.password || parsed.port) throw new Error('URL non autorisée.');
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const platform = Object.entries(HOSTS).find(([, domains]) => domains.some((domain) => hostnameMatches(hostname, domain)))?.[0];
    if (!platform) throw new Error('Plateforme non supportée.');
    return { url: parsed.toString(), platform };
}

function normalizeThumbnail(value) {
    return value ? String(value).replace(/\/vi_webp\//, '/vi/').replace(/\.webp($|\?)/i, '.jpg$1') : '';
}

function buildArgs(platform, format, outputTemplate, url, options = {}) {
    const common = [
        '--newline', '--no-warnings', '--no-colors', '--no-playlist',
        '--socket-timeout', '20', '--retries', '3', '--fragment-retries', '3',
        '--max-filesize', String(MAX_FILE_SIZE), '--match-filter', `duration <= ${MAX_DURATION_SECONDS}`,
        '--progress-delta', '0.2', '--progress-template',
        'download:PROGRESS:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._total_bytes_str)s'
    ];
    if (platform === 'youtube' && options.cookiesFile) common.push('--cookies', options.cookiesFile);
    const simple = (selector) => [...common, '-f', selector, '--merge-output-format', 'mp4', '-o', outputTemplate, url];
    if (format === 'mp3') return [...common, '-x', '--audio-format', 'mp3', '--audio-quality', '0', '-o', outputTemplate, url];
    if (platform === 'tiktok' || platform === 'instagram' || platform === 'twitter') return simple('best[height<=720][ext=mp4]/best[height<=720]/best');
    if (platform === 'pornhub') return simple('best[height<=720][ext=mp4]/best[height<=720]/best');
    if (format === '1080') return simple('bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best[height<=1080]/best');
    if (format === '720') return simple('bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio/best[height<=720]/best');
    return simple('bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best');
}

function parseProgress(chunk, callback) {
    for (const line of String(chunk).split(/\r?\n/)) {
        const match = line.match(PROGRESS_RE);
        if (match) callback({ percent: Math.min(100, Math.max(0, parseFloat(match[1]))), speed: match[2].trim(), eta: match[3].trim(), size: match[4].trim() });
    }
}

function errorMessage(stderr, code) {
    const lines = String(stderr).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const useful = lines.slice(-3).join(' ');
    if (/duration.*longer|match-filter/i.test(useful)) return 'La durée de ce média dépasse la limite autorisée de 2 heures.';
    if (/filesize|larger than/i.test(useful)) return 'La taille estimée dépasse la limite autorisée de 1 Gio.';
    if (/private|sign in|login required|unavailable/i.test(useful)) return 'Ce média est privé, indisponible ou nécessite une autorisation non fournie.';
    return useful.slice(-600) || `yt-dlp a échoué (code ${code ?? 'inconnu'}).`;
}

function runCancelableYtDlp(args, onProgress, timeoutMs) {
    let child;
    const promise = new Promise((resolve, reject) => {
        child = spawn(YTDLP, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '', settled = false;
        const finish = (error, output) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            error ? reject(error) : resolve(output);
        };
        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            finish(new Error('Le traitement a dépassé la durée maximale autorisée.'));
        }, timeoutMs);
        child.stdout.on('data', (chunk) => { stdout += chunk; parseProgress(chunk, onProgress); });
        child.stderr.on('data', (chunk) => { stderr += chunk; parseProgress(chunk, onProgress); });
        child.once('error', (error) => finish(new Error(`Impossible de lancer yt-dlp : ${error.message}`)));
        child.once('close', (code, signal) => code === 0 ? finish(null, stdout) : finish(new Error(signal === 'SIGTERM' ? 'Traitement annulé.' : errorMessage(stderr, code))));
    });
    promise.cancel = () => { if (child && !child.killed) child.kill('SIGTERM'); };
    return promise;
}

function broadcast(job, data) {
    const payload = `data: ${JSON.stringify(data)}\n\n`;
    for (const response of job.clients) { try { response.write(payload); } catch {} }
}

function activeJobs() { return [...jobs.values()].filter((job) => ['queued', 'running'].includes(job.status)); }
function activeJobsForIp(ip) { return activeJobs().filter((job) => job.ip === ip).length; }
function cleanTargetDir(job) { fs.rmSync(job.targetDir, { recursive: true, force: true }); }
function findOutputFile(targetDir) {
    const files = fs.readdirSync(targetDir).filter((file) => !file.endsWith('.part') && !file.endsWith('.ytdl') && !file.endsWith('.temp'));
    if (files.length !== 1) throw new Error(files.length ? 'Résultat de téléchargement ambigu.' : 'Aucun fichier téléchargé.');
    return files[0];
}
function publicJob(job) {
    return { status: job.status, percent: job.percent, speed: job.speed, eta: job.eta, downloadUrl: job.downloadUrl, saveUrl: job.saveUrl, fileName: job.friendlyName, size: job.fileSize, isVideo: job.isVideo, error: job.error };
}

async function fetchInfo(rawUrl) {
    const source = parseSupportedUrl(rawUrl);
    // YouTube : informations via MZOUTI Media (backend interne, serveur-à-serveur).
    if (source.platform === 'youtube') {
        const info = await mzouti.fetchYouTubeInfo(source.url);
        const plugin = PLUGINS.find((item) => item.name === source.platform);
        return {
            title: info.title || 'Vidéo',
            thumbnail: normalizeThumbnail(info.thumbnail_url || ''),
            duration: fmtDuration(info.duration),
            views: '—',
            author: info.uploader || info.channel_title || '—',
            platform: plugin?.name || source.platform
        };
    }
    let cookies;
    try {
        cookies = source.platform === 'youtube' ? prepareCookiesFile() : null;
        const args = ['-J', '--no-playlist', '--no-warnings', '--socket-timeout', '20', '--max-filesize', String(MAX_FILE_SIZE), '--match-filter', `duration <= ${MAX_DURATION_SECONDS}`];
        if (cookies) args.push('--cookies', cookies.path);
        args.push(source.url);
        const out = await runCancelableYtDlp(args, null, INFO_TIMEOUT_MS);
        const info = JSON.parse(out);
        const plugin = PLUGINS.find((item) => item.name === source.platform);
        return { title: info.title || 'Vidéo', thumbnail: normalizeThumbnail(info.thumbnail), duration: fmtDuration(info.duration), views: fmtViews(info.view_count), author: info.uploader || info.channel || info.creator || '—', platform: plugin?.name || source.platform };
    } finally { cookies?.cleanup(); }
}

function createDownload({ rawUrl, format = 'auto', ip = 'public-api', rightsConfirmed = false }) {
    const source = parseSupportedUrl(rawUrl);
    // YouTube via MZOUTI Media : la confirmation des droits doit être explicite
    // (action utilisateur dans MARCO-XMD). Jamais validée automatiquement.
    if (source.platform === 'youtube' && rightsConfirmed !== true) {
        throw Object.assign(new Error('Confirmation explicite des droits requise avant le téléchargement YouTube.'), { status: 400, code: 'RIGHTS_NOT_CONFIRMED' });
    }
    if (activeJobs().length >= MAX_ACTIVE_JOBS) throw Object.assign(new Error('Le serveur traite déjà plusieurs téléchargements.'), { status: 429 });
    if (activeJobsForIp(ip) >= MAX_ACTIVE_JOBS_PER_IP) throw Object.assign(new Error('Un téléchargement est déjà en cours depuis cette connexion.'), { status: 429 });
    const id = crypto.randomUUID();
    const targetDir = path.join(DOWNLOAD_DIR, id);
    fs.mkdirSync(targetDir, { recursive: true });
    const abortController = new AbortController();
    const job = { id, ip, targetDir, status: 'queued', percent: 0, speed: '', eta: '', size: '', downloadUrl: null, saveUrl: null, error: null, fileName: null, friendlyName: null, fileSize: 0, isVideo: true, clients: new Set(), platform: source.platform, process: null, abortController, createdAt: Date.now() };
    jobs.set(id, job);
    setImmediate(() => {
        job.status = 'running';
        // YouTube : récupération du fichier par MZOUTI Media (serveur-à-serveur),
        // écrite dans le même stockage temporaire tmp/<jobId>/ que les autres plateformes.
        // MZOUTI ne fournit pas de progression : aucun pourcentage n'est inventé.
        if (source.platform === 'youtube') {
            mzouti.downloadYouTubeToDir({ url: source.url, format, rightsConfirmed, targetDir, signal: abortController.signal })
                .then(({ fileName, size }) => {
                    if (job.status === 'canceled') return;
                    const ext = path.extname(fileName).slice(1).toLowerCase() || 'mp4';
                    job.status = 'done'; job.percent = 100; job.fileName = fileName; job.friendlyName = `marco_${id.slice(0, 8)}.${ext}`; job.fileSize = size; job.isVideo = !['mp3', 'm4a', 'wav', 'aac', 'opus'].includes(ext); job.downloadUrl = `/api/video/stream/${id}`; job.saveUrl = `/api/video/save/${id}`;
                    broadcast(job, { type: 'done', downloadUrl: job.downloadUrl, saveUrl: job.saveUrl, fileName: job.friendlyName, size, isVideo: job.isVideo });
                })
                .catch((error) => {
                    if (job.status !== 'canceled') { job.status = 'error'; job.error = error.message; broadcast(job, { type: 'error', message: error.message }); }
                    cleanTargetDir(job);
                })
                .finally(() => { job.process = null; });
            return;
        }
        let cookies;
        try {
            cookies = source.platform === 'youtube' ? prepareCookiesFile() : null;
            const outputTemplate = path.join(targetDir, 'media.%(ext)s');
            const args = buildArgs(source.platform, format, outputTemplate, source.url, { cookiesFile: cookies?.path });
            const task = runCancelableYtDlp(args, (progress) => { job.percent = progress.percent; job.speed = progress.speed; job.eta = progress.eta; job.size = progress.size; broadcast(job, { type: 'progress', ...progress }); }, JOB_TIMEOUT_MS);
            job.process = task;
            task.then(() => {
                const fileName = findOutputFile(targetDir);
                const fullPath = path.join(targetDir, fileName);
                const stat = fs.statSync(fullPath);
                if (!stat.isFile() || stat.size > MAX_FILE_SIZE) throw new Error('Le fichier dépasse la taille maximale autorisée.');
                const ext = path.extname(fileName).slice(1).toLowerCase() || 'mp4';
                job.status = 'done'; job.percent = 100; job.fileName = fileName; job.friendlyName = `marco_${id.slice(0, 8)}.${ext}`; job.fileSize = stat.size; job.isVideo = !['mp3', 'm4a', 'wav', 'aac', 'opus'].includes(ext); job.downloadUrl = `/api/video/stream/${id}`; job.saveUrl = `/api/video/save/${id}`;
                broadcast(job, { type: 'done', downloadUrl: job.downloadUrl, saveUrl: job.saveUrl, fileName: job.friendlyName, size: stat.size, isVideo: job.isVideo });
            }).catch((error) => { if (job.status !== 'canceled') { job.status = 'error'; job.error = error.message; broadcast(job, { type: 'error', message: error.message }); } cleanTargetDir(job); }).finally(() => { cookies?.cleanup(); job.process = null; });
        } catch (error) { job.status = 'error'; job.error = error.message; cleanTargetDir(job); }
    });
    return { jobId: id };
}

router.get('/api/video/info', async (req, res) => {
    try { return res.json(await fetchInfo(req.query.url)); } catch (error) { return res.status(error.status || 502).json({ error: error.message }); }
});

router.post('/api/video/download', (req, res) => {
    const format = ['auto', '1080', '720', 'mp3'].includes(req.body?.format) ? req.body.format : 'auto';
    const rightsConfirmed = req.body?.rights_confirmed === true;
    try { return res.status(202).json({ success: true, ...createDownload({ rawUrl: req.body?.url, format, ip: req.ip, rightsConfirmed }) }); } catch (error) { return res.status(error.status || 400).json({ error: error.message, code: error.code || undefined }); }
});

router.get('/api/video/progress/:jobId', (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job) return res.status(404).end();
    res.setHeader('Content-Type', 'text/event-stream'); res.setHeader('Cache-Control', 'no-cache'); res.setHeader('Connection', 'keep-alive'); res.setHeader('X-Accel-Buffering', 'no'); res.flushHeaders();
    res.write(`data: ${JSON.stringify({ type: 'progress', percent: job.percent, speed: job.speed, eta: job.eta, size: job.size })}\n\n`);
    if (job.status === 'done') { res.write(`data: ${JSON.stringify({ type: 'done', downloadUrl: job.downloadUrl, saveUrl: job.saveUrl, fileName: job.friendlyName, size: job.fileSize, isVideo: job.isVideo })}\n\n`); return setTimeout(() => res.end(), 100); }
    if (['error', 'canceled'].includes(job.status)) { res.write(`data: ${JSON.stringify({ type: 'error', message: job.error || 'Téléchargement annulé.' })}\n\n`); return setTimeout(() => res.end(), 100); }
    job.clients.add(res); req.on('close', () => job.clients.delete(res));
});

router.get('/api/video/status/:jobId', (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Tâche introuvable ou expirée.' });
    return res.json(publicJob(job));
});

function serveFile(req, res, attachment) {
    const job = jobs.get(req.params.jobId);
    if (!job || job.status !== 'done') return res.status(404).send('Fichier introuvable ou traitement non terminé.');
    const filePath = path.join(job.targetDir, job.fileName);
    if (!fs.existsSync(filePath)) return res.status(404).send('Fichier expiré.');
    const stat = fs.statSync(filePath); const total = stat.size; const range = req.headers.range;
    res.setHeader('Accept-Ranges', 'bytes'); res.setHeader('Content-Type', job.isVideo ? 'video/mp4' : 'audio/mpeg');
    if (attachment) { res.setHeader('Content-Disposition', `attachment; filename="${job.friendlyName}"`); return fs.createReadStream(filePath).pipe(res); }
    if (!range) { res.setHeader('Content-Length', total); return fs.createReadStream(filePath).pipe(res); }
    const match = range.match(/^bytes=(\d*)-(\d*)$/); if (!match) return res.status(416).end();
    let start = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2] || 0)); let end = match[2] ? Number(match[2]) : total - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end >= total) { res.setHeader('Content-Range', `bytes */${total}`); return res.status(416).end(); }
    res.status(206); res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`); res.setHeader('Content-Length', end - start + 1); return fs.createReadStream(filePath, { start, end }).pipe(res);
}
router.get('/api/video/stream/:jobId', (req, res) => serveFile(req, res, false));
router.get('/api/video/save/:jobId', (req, res) => serveFile(req, res, true));

router.delete('/api/video/:jobId', (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Tâche introuvable.' });
    if (job.process) job.process.cancel();
    if (job.abortController) job.abortController.abort();
    if (['queued', 'running'].includes(job.status)) { job.status = 'canceled'; job.error = 'Téléchargement annulé.'; broadcast(job, { type: 'error', message: job.error }); }
    cleanTargetDir(job); job.clients.forEach((client) => { try { client.end(); } catch {} }); job.clients.clear(); jobs.delete(job.id);
    return res.json({ ok: true, status: 'canceled' });
});

router.get('/api/video/thumb', async (req, res) => {
    const value = String(req.query.url || ''); let parsed;
    try { parsed = new URL(value); } catch { return res.status(400).end('URL invalide'); }
    const allowed = ['i.ytimg.com', 'img.youtube.com', 'ytimg.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tikcdn.com', 'cdninstagram.com', 'fbcdn.net'];
    if (parsed.protocol !== 'https:' || !allowed.some((domain) => hostnameMatches(parsed.hostname.toLowerCase(), domain))) return res.status(403).end('Domaine non autorisé');
    try {
        const axios = require('axios'); const response = await axios.get(parsed.toString(), { responseType: 'arraybuffer', timeout: 20000, maxRedirects: 0, maxContentLength: 5 * 1024 * 1024, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' } });
        res.setHeader('Content-Type', response.headers['content-type'] || 'image/jpeg'); res.setHeader('Cache-Control', 'public, max-age=3600'); return res.end(Buffer.from(response.data));
    } catch { return res.status(502).end('Impossible de charger la miniature.'); }
});

setInterval(() => {
    const now = Date.now();
    for (const [id, job] of jobs) if (now - job.createdAt > JOB_TTL_MS) { if (job.process) job.process.cancel(); cleanTargetDir(job); job.clients.forEach((client) => { try { client.end(); } catch {} }); jobs.delete(id); }
}, 5 * 60 * 1000).unref();

router._test = { parseSupportedUrl, buildArgs, jobs, DOWNLOAD_DIR, MAX_FILE_SIZE, fetchInfo, createDownload, publicJob, serveFile };
module.exports = router;

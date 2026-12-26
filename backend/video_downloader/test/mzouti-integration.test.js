const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const SECRET = 'test-internal-secret-0123456789abcdef';
const YT_URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const TIKTOK_URL = 'https://www.tiktok.com/@demo/video/1234567890';

let fakeServer;
let fakePort;
let mode = 'ok';

function startFakeMzouti() {
    return new Promise((resolve) => {
        fakeServer = http.createServer(async (req, res) => {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            let body = {};
            try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch {}
            const auth = req.headers.authorization || '';
            if (mode === 'wrong-key' || auth !== `Bearer ${SECRET}`) {
                res.writeHead(401, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentification requise.' } }));
            }
            if (mode === 'hang') return; // ne répond jamais : déclenche le timeout client
            if (req.url === '/internal/v1/youtube/info') {
                if (!String(body.url || '').includes('youtube')) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, error: { code: 'INVALID_YOUTUBE_URL', message: 'bad' } }));
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: true, data: { platform: 'youtube', video_id: 'dQw4w9WgXcQ', title: 'Demo Video', duration: 212, uploader: 'Demo Channel', is_live: false, webpage_url: YT_URL } }));
            }
            if (req.url === '/internal/v1/youtube/download') {
                if (body.rights_confirmed !== true) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ success: false, error: { code: 'RIGHTS_NOT_CONFIRMED', message: 'rights required' } }));
                }
                const isMp3 = body.format === 'mp3';
                const payload = Buffer.from(isMp3 ? 'FAKE-MP3-CONTENT' : 'FAKE-MP4-CONTENT');
                res.writeHead(200, {
                    'Content-Type': isMp3 ? 'audio/mpeg' : 'video/mp4',
                    'Content-Length': String(payload.length),
                    'Content-Disposition': `attachment; filename="mzouti-dQw4w9WgXcQ.${body.format}"`
                });
                return res.end(payload);
            }
            res.writeHead(404, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'nope' } }));
        });
        fakeServer.listen(0, '127.0.0.1', () => {
            fakePort = fakeServer.address().port;
            resolve();
        });
    });
}

async function waitForJob(jobs, id, timeoutMs = 8000) {
    const started = Date.now();
    for (;;) {
        const job = jobs.get(id);
        if (job && ['done', 'error'].includes(job.status)) return job;
        if (Date.now() - started > timeoutMs) throw new Error('Job timeout dans le test');
        await new Promise((r) => setTimeout(r, 100));
    }
}

test.before(async () => {
    await startFakeMzouti();
    process.env.MEDIA_INTERNAL_BASE_URL = `http://127.0.0.1:${fakePort}`;
    process.env.MEDIA_INTERNAL_API_KEY = SECRET;
    process.env.MEDIA_DOWNLOAD_TIMEOUT_MS = '3000';
    process.env.MEDIA_INFO_TIMEOUT_MS = '3000';
});

test.after(async () => {
    await new Promise((resolve) => fakeServer.close(resolve));
});

test('info YouTube passe par MZOUTI Media (Bearer serveur-à-serveur)', async () => {
    mode = 'ok';
    delete require.cache[require.resolve('../lib/mzoutiClient')];
    const mzouti = require('../lib/mzoutiClient');
    const info = await mzouti.fetchYouTubeInfo(YT_URL);
    assert.equal(info.title, 'Demo Video');
    assert.equal(info.video_id, 'dQw4w9WgXcQ');
});

test('refus sans confirmation explicite des droits (avant tout appel réseau)', async () => {
    mode = 'ok';
    const router = require('../routes');
    assert.throws(
        () => router._test.createDownload({ rawUrl: YT_URL, format: 'mp3', ip: 'test-no-rights' }),
        (error) => error.status === 400 && error.code === 'RIGHTS_NOT_CONFIRMED'
    );
    assert.throws(
        () => router._test.createDownload({ rawUrl: YT_URL, format: 'mp4', ip: 'test-no-rights-2', rightsConfirmed: false }),
        /Confirmation explicite/
    );
});

test('téléchargement MP3 via MZOUTI : fichier dans tmp/<jobId>, statut et SSE cohérents', async (t) => {
    mode = 'ok';
    const router = require('../routes');
    const { jobId } = router._test.createDownload({ rawUrl: YT_URL, format: 'mp3', ip: 'test-mp3', rightsConfirmed: true });
    const job = await waitForJob(router._test.jobs, jobId);
    assert.equal(job.status, 'done');
    assert.equal(job.isVideo, false);
    const filePath = path.join(job.targetDir, job.fileName);
    assert.ok(fs.existsSync(filePath), 'le fichier doit exister dans le stockage temporaire MARCO-XMD');
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'FAKE-MP3-CONTENT');
    const pub = router._test.publicJob(job);
    assert.equal(pub.status, 'done');
    assert.equal(pub.percent, 100);
    assert.equal(pub.downloadUrl, `/api/video/stream/${jobId}`);
    assert.equal(pub.saveUrl, `/api/video/save/${jobId}`);
    t.after(() => { try { fs.rmSync(job.targetDir, { recursive: true, force: true }); } catch {} });
});

test('téléchargement MP4 via MZOUTI', async (t) => {
    mode = 'ok';
    const router = require('../routes');
    const { jobId } = router._test.createDownload({ rawUrl: YT_URL, format: 'auto', ip: 'test-mp4', rightsConfirmed: true });
    const job = await waitForJob(router._test.jobs, jobId);
    assert.equal(job.status, 'done');
    assert.equal(job.isVideo, true);
    assert.ok(job.fileName.endsWith('.mp4'));
    assert.equal(fs.readFileSync(path.join(job.targetDir, job.fileName), 'utf8'), 'FAKE-MP4-CONTENT');
    t.after(() => { try { fs.rmSync(job.targetDir, { recursive: true, force: true }); } catch {} });
});

test('clé interne incorrecte : erreur explicite et sécurisée, aucun secret exposé', async () => {
    mode = 'wrong-key';
    delete require.cache[require.resolve('../lib/mzoutiClient')];
    const mzouti = require('../lib/mzoutiClient');
    await assert.rejects(
        () => mzouti.fetchYouTubeInfo(YT_URL),
        (error) => error.status === 503 && error.code === 'MEDIA_AUTH_FAILED' && !String(error.message).includes(SECRET)
    );
    mode = 'ok';
});

test('service indisponible : erreur MEDIA_UNAVAILABLE propre', async () => {
    const saved = process.env.MEDIA_INTERNAL_BASE_URL;
    process.env.MEDIA_INTERNAL_BASE_URL = 'http://127.0.0.1:1';
    delete require.cache[require.resolve('../lib/mzoutiClient')];
    const mzouti = require('../lib/mzoutiClient');
    await assert.rejects(
        () => mzouti.fetchYouTubeInfo(YT_URL),
        (error) => error.status === 502 && error.code === 'MEDIA_UNAVAILABLE'
    );
    process.env.MEDIA_INTERNAL_BASE_URL = saved;
    delete require.cache[require.resolve('../lib/mzoutiClient')];
});

test('délai dépassé : erreur MEDIA_TIMEOUT', async () => {
    mode = 'hang';
    delete require.cache[require.resolve('../lib/mzoutiClient')];
    const mzouti = require('../lib/mzoutiClient');
    const started = Date.now();
    await assert.rejects(
        () => mzouti.fetchYouTubeInfo(YT_URL),
        (error) => error.status === 504 && error.code === 'MEDIA_TIMEOUT'
    );
    assert.ok(Date.now() - started < 8000, 'le timeout doit se déclencher rapidement');
    mode = 'ok';
});

test('configuration absente : erreur explicite MEDIA_NOT_CONFIGURED', async () => {
    const saved = process.env.MEDIA_INTERNAL_API_KEY;
    process.env.MEDIA_INTERNAL_API_KEY = '';
    delete require.cache[require.resolve('../lib/mzoutiClient')];
    const mzouti = require('../lib/mzoutiClient');
    await assert.rejects(
        () => mzouti.fetchYouTubeInfo(YT_URL),
        (error) => error.status === 503 && error.code === 'MEDIA_NOT_CONFIGURED'
    );
    process.env.MEDIA_INTERNAL_API_KEY = saved;
    delete require.cache[require.resolve('../lib/mzoutiClient')];
});

test('non-régression : TikTok ne passe pas par MZOUTI et ne requiert pas les droits', () => {
    const router = require('../routes');
    const parsed = router._test.parseSupportedUrl(TIKTOK_URL);
    assert.equal(parsed.platform, 'tiktok');
    const args = router._test.buildArgs('tiktok', 'auto', '/tmp/job/media.%(ext)s', TIKTOK_URL);
    assert.ok(args.includes('--no-playlist'));
    assert.ok(args.some((a) => String(a).includes('best[height<=720]')));
});

test('non-régression : le plugin YouTube et les plateformes restent enregistrés', () => {
    const youtube = require('../plugins/youtube');
    assert.equal(youtube.name, 'youtube');
    assert.ok(youtube.formatArgs('mp3', '320').includes('--audio-format'));
    const tiktok = require('../plugins/tiktok');
    assert.equal(tiktok.name, 'tiktok');
    const instagram = require('../plugins/instagram');
    assert.equal(instagram.name, 'instagram');
    const facebook = require('../plugins/facebook');
    assert.equal(facebook.name, 'facebook');
});

test('aucun secret dans le frontend ni dans le code du routeur', () => {
    const repoRoot = path.join(__dirname, '..', '..', '..');
    const frontendIndex = fs.readFileSync(path.join(repoRoot, 'frontend/public/index.html'), 'utf8');
    assert.ok(!frontendIndex.includes(SECRET));
    assert.ok(!frontendIndex.includes('MEDIA_INTERNAL_API_KEY'));
    const routesSource = fs.readFileSync(path.join(__dirname, '..', 'routes.js'), 'utf8');
    assert.ok(!routesSource.includes(SECRET), 'le secret de test ne doit pas être en dur dans routes.js');
});

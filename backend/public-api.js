const express = require('express');
const path = require('path');
const crypto = require('crypto');
const lyrics = require('./marco_lyrics/lib/lyrics');
const tts = require('./voice_studio/lib/tts');
const video = require('./video_downloader/routes');

const router = express.Router();
const VERSION = 'v1';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://btavjbuzreapisdnmetv.supabase.co').replace(/\/$/, '');
const PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
const MAX_PROJECT_NAME = 80;
const SERVICE_CONFIG = {
    lyrics: { name: 'Marco Lyrics', description: 'Recherche de paroles.', prefix: 'mrc-ly-', permissions: ['lyrics:read'] },
    voice: { name: 'Voice Studio', description: 'Synthèse vocale Edge TTS.', prefix: 'mrc-vg-', permissions: ['voice:read', 'voice:generate'] },
    video_downloader: { name: 'Video Downloader', description: 'Informations et téléchargement de médias pris en charge.', prefix: 'mrc-vd-', permissions: ['video:info', 'video:download', 'video:status'] },
    porn_downloader: { name: 'Porn Downloader', description: 'Téléchargement PornHub uniquement.', prefix: 'mrc-pd-', permissions: ['porn:info', 'porn:download', 'porn:status'] }
};
const ENDPOINTS = [
    { method: 'GET', path: '/api/v1/services', service: null, permission: null },
    { method: 'GET', path: '/api/v1/lyrics/search', service: 'lyrics', permission: 'lyrics:read' },
    { method: 'GET', path: '/api/v1/voice/status', service: 'voice', permission: 'voice:read' },
    { method: 'POST', path: '/api/v1/voice/generate', service: 'voice', permission: 'voice:generate' },
    { method: 'POST', path: '/api/v1/video/info', service: 'video_downloader', permission: 'video:info' },
    { method: 'POST', path: '/api/v1/video/download', service: 'video_downloader', permission: 'video:download' },
    { method: 'GET', path: '/api/v1/video/status/:jobId', service: 'video_downloader', permission: 'video:status' },
    { method: 'GET', path: '/api/v1/video/progress/:jobId', service: 'video_downloader', permission: 'video:status' },
    { method: 'GET', path: '/api/v1/video/stream/:jobId', service: 'video_downloader', permission: 'video:download' },
    { method: 'GET', path: '/api/v1/video/save/:jobId', service: 'video_downloader', permission: 'video:download' },
    { method: 'POST', path: '/api/v1/porn/info', service: 'porn_downloader', permission: 'porn:info' },
    { method: 'POST', path: '/api/v1/porn/download', service: 'porn_downloader', permission: 'porn:download' },
    { method: 'GET', path: '/api/v1/porn/status/:jobId', service: 'porn_downloader', permission: 'porn:status' },
    { method: 'GET', path: '/api/v1/porn/progress/:jobId', service: 'porn_downloader', permission: 'porn:status' },
    { method: 'GET', path: '/api/v1/porn/stream/:jobId', service: 'porn_downloader', permission: 'porn:download' },
    { method: 'GET', path: '/api/v1/porn/save/:jobId', service: 'porn_downloader', permission: 'porn:download' }
];
const SERVICES = Object.entries(SERVICE_CONFIG).map(([id, config]) => ({ id, ...config, active: true }));
const minuteBuckets = new Map();

function jsonError(res, status, code, message, details) { return res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } }); }
function hashKey(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function safeId(value) { return /^[0-9a-f-]{36}$/i.test(String(value)); }
function supabaseHeaders(token, extra = {}) {
    const serverKey = Boolean(token && (token === SERVICE_ROLE_KEY || String(token).startsWith('sb_secret_')));
    const headers = { apikey: serverKey ? (SERVICE_ROLE_KEY || token) : PUBLISHABLE_KEY, 'Content-Type': 'application/json' };
    // Les nouvelles clés sb_secret_* ne sont pas des JWT : elles doivent rester
    // uniquement dans apikey. Les appels de gestion utilisent le JWT utilisateur.
    if (token && (!serverKey || !String(token).startsWith('sb_'))) headers.Authorization = `Bearer ${token}`;
    return { ...headers, ...extra };
}
async function supabase(table, options = {}, token = SERVICE_ROLE_KEY) {
    if (!SERVICE_ROLE_KEY && token === SERVICE_ROLE_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
    const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}`, { ...options, headers: supabaseHeaders(token, options.headers) });
    const text = await response.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!response.ok) throw Object.assign(new Error(data?.message || `Supabase error ${response.status}`), { status: response.status, data });
    return { data, response };
}
async function rpcQuota(keyId) {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/consume_api_quota`, { method: 'POST', headers: supabaseHeaders(SERVICE_ROLE_KEY), body: JSON.stringify({ p_api_key_id: keyId }) });
    const data = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(data) || !data[0]) throw new Error('Quota RPC indisponible');
    return data[0];
}
async function userFromBearer(req) {
    const auth = String(req.headers.authorization || ''); if (!auth.startsWith('Bearer ') || !PUBLISHABLE_KEY) return null;
    const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: PUBLISHABLE_KEY, Authorization: auth } }); return response.ok ? response.json() : null;
}
function managementAuth(req, res, next) { userFromBearer(req).then(user => user?.id ? (req.user = user, next()) : jsonError(res, 401, 'unauthorized', 'Une session utilisateur Supabase valide est requise.')).catch(() => jsonError(res, 401, 'unauthorized', 'Une session utilisateur Supabase valide est requise.')); }
function routeConfig(req) {
    return ENDPOINTS.find(item => {
        if (item.method !== req.method) return false;
        const expected = item.path.split('/');
        const actual = req.path.split('/');
        return expected.length === actual.length && expected.every((part, index) => part.startsWith(':') || part === actual[index]);
    });
}
async function findKey(raw) {
    if (!raw || raw.length > 160 || !raw.includes('_')) return null;
    const { data } = await supabase(`api_keys?select=id,user_id,service_id,project_name,permissions,quota_daily,status,expires_at,created_at,last_used_at&key_hash=eq.${encodeURIComponent(hashKey(raw))}&limit=1`);
    return data?.[0] || null;
}
async function logRequest(key, req, status, durationMs) {
    if (!SERVICE_ROLE_KEY || !key) return;
    try {
        await supabase('api_request_logs', { method: 'POST', body: JSON.stringify({ api_key_id: key.id, user_id: key.user_id, method: req.method, path: req.path, status_code: status, duration_ms: Math.max(0, Math.round(durationMs)), ip_hash: hashKey(String(req.ip || '')), user_agent: String(req.get('user-agent') || '').slice(0, 240) }) });
        await supabase(`api_keys?id=eq.${encodeURIComponent(key.id)}`, { method: 'PATCH', body: JSON.stringify({ last_used_at: new Date().toISOString() }) });
    } catch (error) { console.error('[public-api] request log error:', error.message); }
}
function minuteLimit(keyId) { const now = Date.now(); const bucket = minuteBuckets.get(keyId); if (!bucket || now - bucket.startedAt >= 60000) { minuteBuckets.set(keyId, { startedAt: now, count: 1 }); return true; } if (bucket.count >= 60) return false; bucket.count += 1; return true; }
async function publicApiAuth(req, res, next) {
    const started = Date.now();
    try {
        if (!SERVICE_ROLE_KEY) return jsonError(res, 503, 'api_not_configured', 'L’API publique n’est pas configurée sur ce serveur.');
        const config = routeConfig(req); const raw = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim(); const key = await findKey(raw);
        if (!key) return jsonError(res, 401, 'invalid_api_key', 'Clé API absente, invalide ou révoquée.');
        if (key.status !== 'active') return jsonError(res, 401, 'api_key_revoked', 'Cette clé API a été révoquée.');
        if (key.expires_at && new Date(key.expires_at) <= new Date()) return jsonError(res, 401, 'api_key_expired', 'Cette clé API a expiré.');
        if (config?.service && key.service_id !== config.service) return jsonError(res, 403, 'wrong_service', 'Cette clé n’est pas autorisée pour ce service.');
        if (config?.permission && (!Array.isArray(key.permissions) || !key.permissions.includes(config.permission))) return jsonError(res, 403, 'insufficient_permissions', `La permission ${config.permission} est requise.`);
        if (!minuteLimit(key.id)) { await logRequest(key, req, 429, Date.now() - started); return jsonError(res, 429, 'rate_limited', 'Limite de 60 requêtes par minute atteinte.'); }
        const quota = await rpcQuota(key.id);
        if (!quota.allowed) { await logRequest(key, req, 429, Date.now() - started); return jsonError(res, 429, 'quota_exceeded', 'Le quota quotidien UTC de cette clé est épuisé.', { quota: quota.quota, used: quota.used, period: 'UTC day' }); }
        req.apiKey = key; res.on('finish', () => void logRequest(key, req, res.statusCode, Date.now() - started)); next();
    } catch (error) { console.error('[public-api] auth error:', error.message); return jsonError(res, 503, 'api_unavailable', 'Le service d’authentification API est temporairement indisponible.'); }
}
function servicePermissions(serviceId, permissions) { const allowed = SERVICE_CONFIG[serviceId]?.permissions || []; return Array.isArray(permissions) && permissions.length > 0 && permissions.every(item => allowed.includes(item)); }
function expiry(value) { if (value === null || value === undefined || value === '') return null; const date = new Date(value); if (Number.isNaN(date.getTime()) || date <= new Date()) return false; return date.toISOString(); }
function createRawKey(serviceId) { const prefix = SERVICE_CONFIG[serviceId].prefix; return `${prefix}${crypto.randomBytes(32).toString('base64url')}`; }
function publicKeyRecord(row) { return { id: row.id, service_id: row.service_id, project_name: row.project_name, key_prefix: row.key_prefix, permissions: row.permissions, quota_daily: row.quota_daily, status: row.status, expires_at: row.expires_at, created_at: row.created_at, last_used_at: row.last_used_at }; }

router.get('/api/developer/services', managementAuth, (req, res) => res.json({ version: VERSION, services: SERVICES, documentation: '/docs/api' }));
router.get('/api/developer/keys', managementAuth, async (req, res) => { try { const filter = req.query.service_id && SERVICE_CONFIG[req.query.service_id] ? `&service_id=eq.${encodeURIComponent(req.query.service_id)}` : ''; const { data } = await supabase(`api_keys?select=id,service_id,project_name,key_prefix,permissions,quota_daily,status,expires_at,created_at,last_used_at&user_id=eq.${encodeURIComponent(req.user.id)}${filter}&order=created_at.desc`, {}, req.headers.authorization.slice(7)); return res.json({ keys: (data || []).map(publicKeyRecord) }); } catch { return jsonError(res, 503, 'storage_unavailable', 'Impossible de charger les clés API.'); } });
async function createKey(req, res, serviceId, overrides = {}) {
    const projectName = String(overrides.projectName ?? req.body?.projectName ?? '').trim(); const permissions = [...new Set(overrides.permissions ?? req.body?.permissions ?? [])].map(String); const quotaDaily = Number(overrides.quotaDaily ?? req.body?.quotaDaily ?? 100); const expiresAt = expiry(overrides.expiresAt ?? req.body?.expiresAt);
    if (!SERVICE_CONFIG[serviceId]) return jsonError(res, 400, 'invalid_service', 'Service API inconnu.');
    if (!projectName || projectName.length > MAX_PROJECT_NAME) return jsonError(res, 400, 'invalid_project_name', `Le nom du projet est requis et limité à ${MAX_PROJECT_NAME} caractères.`);
    if (!servicePermissions(serviceId, permissions)) return jsonError(res, 400, 'invalid_permissions', 'Les permissions ne correspondent pas au service sélectionné.');
    if (!Number.isInteger(quotaDaily) || quotaDaily < 1 || quotaDaily > 100000) return jsonError(res, 400, 'invalid_quota', 'Le quota quotidien doit être un entier entre 1 et 100000.');
    if (expiresAt === false) return jsonError(res, 400, 'invalid_expiration', 'La date d’expiration doit être future ou vide.');
    const rawKey = createRawKey(serviceId);
    try { const { data } = await supabase('api_keys', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ user_id: req.user.id, service_id: serviceId, project_name: projectName, key_prefix: `${SERVICE_CONFIG[serviceId].prefix}${rawKey.slice(-6)}`, key_hash: hashKey(rawKey), permissions, quota_daily: quotaDaily, expires_at: expiresAt, status: 'active' }) }, req.headers.authorization.slice(7)); return res.status(201).json({ key: rawKey, record: publicKeyRecord(data?.[0] || {}) }); } catch (error) { console.error('[public-api] key creation error:', error.message); return jsonError(res, 503, 'storage_unavailable', 'Impossible de créer la clé API.'); }
}
router.post('/api/developer/keys', managementAuth, (req, res) => createKey(req, res, req.body?.serviceId));
router.post('/api/developer/keys/:id/rotate', managementAuth, async (req, res) => { if (!safeId(req.params.id)) return jsonError(res, 400, 'invalid_key_id', 'Identifiant de clé invalide.'); try { const { data } = await supabase(`api_keys?select=service_id,project_name,permissions,quota_daily,expires_at&id=eq.${req.params.id}&user_id=eq.${req.user.id}&status=eq.active&limit=1`, {}, req.headers.authorization.slice(7)); const old = data?.[0]; if (!old) return jsonError(res, 404, 'not_found', 'Clé active introuvable.'); const result = await createKey({ user: req.user, headers: req.headers, body: { projectName: old.project_name, permissions: old.permissions, quotaDaily: old.quota_daily, expiresAt: old.expires_at } }, res, old.service_id); if (res.headersSent) await supabase(`api_keys?id=eq.${req.params.id}&user_id=eq.${req.user.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'revoked', revoked_at: new Date().toISOString() }) }, req.headers.authorization.slice(7)); return result; } catch { return jsonError(res, 503, 'storage_unavailable', 'Rotation impossible.'); } });
router.delete('/api/developer/keys/:id', managementAuth, async (req, res) => { try { await supabase(`api_keys?id=eq.${encodeURIComponent(req.params.id)}&user_id=eq.${encodeURIComponent(req.user.id)}&status=eq.active`, { method: 'PATCH', body: JSON.stringify({ status: 'revoked', revoked_at: new Date().toISOString() }) }, req.headers.authorization.slice(7)); return res.json({ ok: true, status: 'revoked' }); } catch { return jsonError(res, 503, 'storage_unavailable', 'Impossible de révoquer la clé API.'); } });
router.get('/api/developer/keys/:id/requests', managementAuth, async (req, res) => { try { const { data } = await supabase(`api_request_logs?select=method,path,status_code,duration_ms,created_at&api_key_id=eq.${encodeURIComponent(req.params.id)}&user_id=eq.${encodeURIComponent(req.user.id)}&order=created_at.desc&limit=100`, {}, req.headers.authorization.slice(7)); return res.json({ requests: data || [] }); } catch { return jsonError(res, 503, 'storage_unavailable', 'Impossible de charger l’historique API.'); } });

router.get('/api/v1/services', publicApiAuth, (req, res) => res.json({ version: VERSION, services: SERVICES }));
router.get('/api/v1/lyrics/search', publicApiAuth, async (req, res) => { const q = String(req.query.q || '').trim(); if (!q) return jsonError(res, 400, 'invalid_request', 'Le paramètre q est obligatoire.'); try { const result = await lyrics.search(q, { refresh: req.query.refresh === 'true' }); return res.json({ ok: true, query: q, lyrics: result.lyrics || null, source: result.source || null, video: result.videoInfo || null, alternatives: result.alternatives || [], cached: result.cached || false }); } catch (error) { return jsonError(res, 404, 'not_found', error.message || 'Paroles introuvables.'); } });
router.get('/api/v1/voice/status', publicApiAuth, async (req, res) => { const status = await tts.getStatus(); return res.json({ available: status.available, provider: 'edge-tts', voices: require('./voice_studio/routes')._voices || [] }); });
router.post('/api/v1/voice/generate', publicApiAuth, async (req, res) => { const { text, voice, rate = '+0%', pitch = '+0Hz', volume = '+0%' } = req.body || {}; const allowed = (require('./voice_studio/routes')._voices || []).map(item => item.id); if (typeof text !== 'string' || !text.trim() || text.length > tts.MAX_TEXT_LENGTH || !allowed.includes(voice) || !/^[+-]?\d{1,3}%$/.test(rate) || !/^[+-]?\d{1,2}Hz$/i.test(pitch) || !/^[+-]?\d{1,2}%$/.test(volume)) return jsonError(res, 400, 'invalid_request', 'Paramètres Voice Studio invalides.'); if (!(await tts.getStatus()).available) return jsonError(res, 503, 'service_unavailable', 'Le moteur vocal est indisponible.'); try { const result = await tts.generate({ text: text.trim(), voice, rate, pitch, volume }); return res.json({ ok: true, token: result.token, streamUrl: `/api/voice/stream?token=${result.token}`, downloadUrl: `/api/voice/download?token=${result.token}`, size: result.size, provider: 'edge-tts' }); } catch { return jsonError(res, 502, 'generation_failed', 'La synthèse vocale a échoué.'); } });

async function videoSource(body, expectedPlatform) { const parsed = video._test.parseSupportedUrl(body?.url); if (expectedPlatform && parsed.platform !== expectedPlatform) throw Object.assign(new Error('Plateforme non autorisée pour ce service.'), { status: 403 }); return parsed; }
router.post('/api/v1/video/info', publicApiAuth, async (req, res) => { try { const source = await videoSource(req.body, null); return res.json({ ok: true, ...(await video._test.fetchInfo(source.url)) }); } catch (error) { return jsonError(res, error.status || 400, 'video_info_failed', error.message); } });
router.post('/api/v1/video/download', publicApiAuth, (req, res) => { try { const source = video._test.parseSupportedUrl(req.body?.url); if (source.platform === 'pornhub') return jsonError(res, 403, 'wrong_service', 'Utilisez une clé Porn Downloader pour PornHub.'); const format = ['auto', '1080', '720', 'mp3'].includes(req.body?.format) ? req.body.format : 'auto'; const rightsConfirmed = req.body?.rights_confirmed === true; return res.status(202).json({ ok: true, ...video._test.createDownload({ rawUrl: source.url, format, ip: `api:${req.apiKey.id}`, rightsConfirmed }) }); } catch (error) { return jsonError(res, error.status || 400, 'video_download_failed', error.message); } });
router.post('/api/v1/porn/info', publicApiAuth, async (req, res) => { try { const source = await videoSource(req.body, 'pornhub'); return res.json({ ok: true, ...(await video._test.fetchInfo(source.url)) }); } catch (error) { return jsonError(res, error.status || 400, 'porn_info_failed', error.message); } });
router.post('/api/v1/porn/download', publicApiAuth, (req, res) => { try { const source = video._test.parseSupportedUrl(req.body?.url); if (source.platform !== 'pornhub') return jsonError(res, 403, 'platform_not_allowed', 'Porn Downloader accepte uniquement PornHub.'); const format = ['auto', '1080', '720', 'mp3'].includes(req.body?.format) ? req.body.format : 'auto'; return res.status(202).json({ ok: true, ...video._test.createDownload({ rawUrl: source.url, format, ip: `api:${req.apiKey.id}` }) }); } catch (error) { return jsonError(res, error.status || 400, 'porn_download_failed', error.message); } });
function publicJob(req, res, expectedPlatform) { const job = video._test.jobs.get(req.params.jobId); if (!job || (expectedPlatform === 'porn' ? job.platform !== 'pornhub' : job.platform === 'pornhub')) return jsonError(res, 404, 'not_found', 'Tâche introuvable ou non autorisée.'); const result = video._test.publicJob(job); if (result.downloadUrl) result.downloadUrl = `/api/v1/${expectedPlatform}/stream/${job.id}`; if (result.saveUrl) result.saveUrl = `/api/v1/${expectedPlatform}/save/${job.id}`; return res.json(result); }
router.get('/api/v1/video/status/:jobId', publicApiAuth, (req, res) => publicJob(req, res, 'video'));
router.get('/api/v1/porn/status/:jobId', publicApiAuth, (req, res) => publicJob(req, res, 'porn'));
router.get('/api/v1/video/progress/:jobId', publicApiAuth, (req, res) => publicJob(req, res, 'video'));
router.get('/api/v1/porn/progress/:jobId', publicApiAuth, (req, res) => publicJob(req, res, 'porn'));
function streamPublic(req, res, expectedPlatform, attachment) { const job = video._test.jobs.get(req.params.jobId); if (!job || (expectedPlatform === 'porn' ? job.platform !== 'pornhub' : job.platform === 'pornhub')) return jsonError(res, 404, 'not_found', 'Fichier introuvable ou non autorisé.'); return video._test.serveFile(req, res, attachment); }
router.get('/api/v1/video/stream/:jobId', publicApiAuth, (req, res) => streamPublic(req, res, 'video', false));
router.get('/api/v1/video/save/:jobId', publicApiAuth, (req, res) => streamPublic(req, res, 'video', true));
router.get('/api/v1/porn/stream/:jobId', publicApiAuth, (req, res) => streamPublic(req, res, 'porn', false));
router.get('/api/v1/porn/save/:jobId', publicApiAuth, (req, res) => streamPublic(req, res, 'porn', true));
router.get('/docs/api', (req, res) => res.sendFile(path.join(__dirname, '..', 'docs', 'api.md')));
module.exports = router;
module.exports.SERVICES = SERVICES;
module.exports.ENDPOINTS = ENDPOINTS;
module.exports._test = { routeConfig, servicePermissions, expiry, hashKey, supabaseHeaders };

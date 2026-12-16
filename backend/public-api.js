const express = require('express');
const crypto = require('crypto');
const lyrics = require('./marco_lyrics/lib/lyrics');
const tts = require('./voice_studio/lib/tts');

const router = express.Router();
const VERSION = 'v1';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://btavjbuzreapisdnmetv.supabase.co').replace(/\/$/, '');
const PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
const KEY_PREFIX = 'mx_live_';
const MAX_PROJECT_NAME = 80;
const MAX_REQUEST_LOG_BODY = 500;

const ENDPOINTS = {
    'lyrics.search': { method: 'GET', path: '/api/v1/lyrics/search', description: 'Rechercher des paroles et les informations vidéo associées.', permission: 'lyrics:read' },
    'voice.status': { method: 'GET', path: '/api/v1/voice/status', description: 'Consulter la disponibilité du moteur vocal et les voix disponibles.', permission: 'voice:read' },
    'voice.generate': { method: 'POST', path: '/api/v1/voice/generate', description: 'Générer un fichier audio à partir d’un texte.', permission: 'voice:generate' }
};
const SERVICES = [
    { id: 'lyrics', name: 'Marco Lyrics', description: 'Recherche de paroles.', permissions: ['lyrics:read'], endpoints: ['lyrics.search'] },
    { id: 'voice', name: 'Voice Studio', description: 'Synthèse vocale Edge TTS.', permissions: ['voice:read', 'voice:generate'], endpoints: ['voice.status', 'voice.generate'] }
];

function jsonError(res, status, code, message, details) {
    return res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });
}
function hashKey(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function redact(value) { return value ? `${value.slice(0, 12)}…${value.slice(-4)}` : ''; }
function supabaseHeaders(token, count = false) {
    const headers = { apikey: SERVICE_ROLE_KEY || PUBLISHABLE_KEY, Authorization: `Bearer ${token || SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' };
    if (count) headers.Prefer = 'count=exact';
    return headers;
}
async function supabase(path, options = {}, token = SERVICE_ROLE_KEY) {
    if (!SERVICE_ROLE_KEY && token === SERVICE_ROLE_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
    const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...options, headers: { ...supabaseHeaders(token), ...(options.headers || {}) } });
    const text = await response.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!response.ok) { const error = new Error(data?.message || data?.hint || `Supabase error ${response.status}`); error.status = response.status; error.data = data; throw error; }
    return { data, response };
}
async function userFromBearer(req) {
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('Bearer ') || !PUBLISHABLE_KEY) return null;
    const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: PUBLISHABLE_KEY, Authorization: auth } });
    return response.ok ? response.json() : null;
}
function managementAuth(req, res, next) {
    userFromBearer(req).then(user => {
        if (!user?.id) return jsonError(res, 401, 'unauthorized', 'Une session utilisateur Supabase valide est requise.');
        req.user = user; next();
    }).catch(() => jsonError(res, 401, 'unauthorized', 'Une session utilisateur Supabase valide est requise.'));
}
async function findKey(raw) {
    if (!raw || !raw.startsWith(KEY_PREFIX) || raw.length > 120) return null;
    const { data } = await supabase(`api_keys?select=id,user_id,project_name,permissions,quota_daily,status,created_at,last_used_at&key_hash=eq.${encodeURIComponent(hashKey(raw))}&status=eq.active&limit=1`);
    return data?.[0] || null;
}
async function logRequest(key, req, status, durationMs) {
    if (!SERVICE_ROLE_KEY || !key) return;
    try {
        await supabase('api_request_logs', { method: 'POST', body: JSON.stringify({ api_key_id: key.id, user_id: key.user_id, method: req.method, path: req.path, status_code: status, duration_ms: durationMs, ip_hash: hashKey(String(req.ip || '')), user_agent: String(req.get('user-agent') || '').slice(0, 240) }) });
        await supabase(`api_keys?id=eq.${encodeURIComponent(key.id)}`, { method: 'PATCH', body: JSON.stringify({ last_used_at: new Date().toISOString() }) });
    } catch (error) { console.error('[public-api] request log error:', error.message); }
}
async function publicApiAuth(req, res, next) {
    const started = Date.now();
    const raw = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    try {
        if (!SERVICE_ROLE_KEY) return jsonError(res, 503, 'api_not_configured', 'L’API publique n’est pas configurée sur ce serveur.');
        const key = await findKey(raw);
        if (!key) return jsonError(res, 401, 'invalid_api_key', 'Clé API absente, invalide ou révoquée.');
        const permission = Object.values(ENDPOINTS).find(item => item.method === req.method && item.path === req.path)?.permission;
        if (permission && (!Array.isArray(key.permissions) || !key.permissions.includes(permission))) {
            await logRequest(key, req, 403, Date.now() - started);
            return jsonError(res, 403, 'insufficient_permissions', `La permission ${permission} est requise.`);
        }
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const countResult = await supabase(`api_request_logs?select=id&api_key_id=eq.${encodeURIComponent(key.id)}&created_at=gte.${encodeURIComponent(since)}&limit=1`, { headers: { Prefer: 'count=exact' } });
        const range = countResult.response.headers.get('content-range') || '';
        const used = Number(range.split('/')[1] || 0);
        if (Number.isFinite(key.quota_daily) && used >= key.quota_daily) {
            await logRequest(key, req, 429, Date.now() - started);
            return jsonError(res, 429, 'quota_exceeded', 'Le quota quotidien de cette clé est épuisé.', { quota: key.quota_daily, period: '24h' });
        }
        req.apiKey = key; req.apiStartedAt = started; res.on('finish', () => void logRequest(key, req, res.statusCode, Date.now() - started));
        next();
    } catch (error) { console.error('[public-api] auth error:', error.message); return jsonError(res, 503, 'api_unavailable', 'Le service d’authentification API est temporairement indisponible.'); }
}

router.get('/api/developer/services', managementAuth, (req, res) => res.json({ version: VERSION, services: SERVICES, documentation: '/docs/api' }));
router.get('/api/developer/keys', managementAuth, async (req, res) => {
    try { const { data } = await supabase(`api_keys?select=id,project_name,permissions,quota_daily,status,created_at,last_used_at&user_id=eq.${encodeURIComponent(req.user.id)}&order=created_at.desc`, {}, req.headers.authorization.slice(7)); return res.json({ keys: data || [] }); }
    catch (error) { return jsonError(res, 503, 'storage_unavailable', 'Impossible de charger les clés API.'); }
});
router.post('/api/developer/keys', managementAuth, async (req, res) => {
    const projectName = String(req.body?.projectName || '').trim();
    const permissions = Array.isArray(req.body?.permissions) ? [...new Set(req.body.permissions.map(String))] : [];
    const quotaDaily = Number(req.body?.quotaDaily || 100);
    const validPermissions = SERVICES.flatMap(service => service.permissions);
    if (!projectName || projectName.length > MAX_PROJECT_NAME) return jsonError(res, 400, 'invalid_project_name', `Le nom du projet est requis et limité à ${MAX_PROJECT_NAME} caractères.`);
    if (!permissions.length || permissions.some(permission => !validPermissions.includes(permission))) return jsonError(res, 400, 'invalid_permissions', 'Les permissions demandées ne correspondent à aucun service publié.');
    if (!Number.isInteger(quotaDaily) || quotaDaily < 1 || quotaDaily > 100000) return jsonError(res, 400, 'invalid_quota', 'Le quota quotidien doit être un entier entre 1 et 100000.');
    const secret = crypto.randomBytes(32).toString('base64url');
    const rawKey = `${KEY_PREFIX}${crypto.randomBytes(8).toString('hex')}_${secret}`;
    try {
        const { data } = await supabase('api_keys', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ user_id: req.user.id, project_name: projectName, key_prefix: redact(rawKey), key_hash: hashKey(rawKey), permissions, quota_daily: quotaDaily, status: 'active' }) }, req.headers.authorization.slice(7));
        return res.status(201).json({ key: rawKey, record: data?.[0] });
    } catch (error) { console.error('[public-api] key creation error:', error.message); return jsonError(res, 503, 'storage_unavailable', 'Impossible de créer la clé API.'); }
});
router.delete('/api/developer/keys/:id', managementAuth, async (req, res) => {
    try { await supabase(`api_keys?id=eq.${encodeURIComponent(req.params.id)}&user_id=eq.${encodeURIComponent(req.user.id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'revoked', revoked_at: new Date().toISOString() }) }, req.headers.authorization.slice(7)); return res.json({ ok: true, status: 'revoked' }); }
    catch { return jsonError(res, 503, 'storage_unavailable', 'Impossible de révoquer la clé API.'); }
});
router.get('/api/developer/keys/:id/requests', managementAuth, async (req, res) => {
    try { const { data } = await supabase(`api_request_logs?select=method,path,status_code,duration_ms,created_at&api_key_id=eq.${encodeURIComponent(req.params.id)}&user_id=eq.${encodeURIComponent(req.user.id)}&order=created_at.desc&limit=100`, {}, req.headers.authorization.slice(7)); return res.json({ requests: data || [] }); }
    catch { return jsonError(res, 503, 'storage_unavailable', 'Impossible de charger l’historique API.'); }
});

router.get('/api/v1/services', publicApiAuth, (req, res) => res.json({ version: VERSION, services: SERVICES }));
router.get('/api/v1/lyrics/search', publicApiAuth, async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) return jsonError(res, 400, 'invalid_request', 'Le paramètre q est obligatoire.');
    try { const result = await lyrics.search(q, { refresh: req.query.refresh === 'true' }); return res.json({ ok: true, query: q, lyrics: result.lyrics || null, source: result.source || null, video: result.videoInfo || null, alternatives: result.alternatives || [], cached: result.cached || false }); }
    catch (error) { return jsonError(res, 404, 'not_found', error.message || 'Paroles introuvables.'); }
});
router.get('/api/v1/voice/status', publicApiAuth, async (req, res) => { const status = await tts.getStatus(); return res.json({ available: status.available, provider: 'edge-tts', voices: require('./voice_studio/routes')._voices || [] }); });
router.post('/api/v1/voice/generate', publicApiAuth, async (req, res) => {
    const { text, voice, rate = '+0%', pitch = '+0Hz', volume = '+0%' } = req.body || {};
    if (typeof text !== 'string' || !text.trim() || text.length > tts.MAX_TEXT_LENGTH) return jsonError(res, 400, 'invalid_request', `text est obligatoire et limité à ${tts.MAX_TEXT_LENGTH} caractères.`);
    if (!/^[+-]?\d{1,3}%$/.test(rate) || !/^[+-]?\d{1,2}Hz$/i.test(pitch) || !/^[+-]?\d{1,2}%$/.test(volume)) return jsonError(res, 400, 'invalid_request', 'rate, pitch ou volume est hors limites.');
    const allowed = ['fr-FR-HenriNeural','fr-FR-RemyMultilingualNeural','fr-FR-DeniseNeural','fr-FR-VivienneMultilingualNeural','fr-FR-EloiseNeural','fr-FR-ClaudeNeural','fr-FR-YvesNeural','fr-FR-JacquelineNeural','fr-FR-JeromeNeural','fr-FR-MauriceNeural','fr-CA-SylvieNeural','fr-CA-AntoineNeural','fr-CA-JeanNeural','fr-CA-ThierryNeural','fr-BE-CharlineNeural','fr-BE-GerardNeural','fr-CH-ArianeNeural','fr-CH-FabriceNeural'];
    if (!allowed.includes(voice)) return jsonError(res, 400, 'invalid_request', 'La voix demandée n’est pas disponible.');
    const status = await tts.getStatus(); if (!status.available) return jsonError(res, 503, 'service_unavailable', 'Le moteur vocal est indisponible.');
    try { const result = await tts.generate({ text: text.trim(), voice, rate, pitch, volume }); return res.json({ ok: true, token: result.token, streamUrl: `/api/voice/stream?token=${result.token}`, downloadUrl: `/api/voice/download?token=${result.token}`, size: result.size, provider: 'edge-tts' }); }
    catch { return jsonError(res, 502, 'generation_failed', 'La synthèse vocale a échoué.'); }
});

router.get('/docs/api', (req, res) => res.sendFile(require('path').join(__dirname, '..', 'docs', 'api.md')));
module.exports = router;
module.exports.SERVICES = SERVICES;
module.exports.ENDPOINTS = ENDPOINTS;

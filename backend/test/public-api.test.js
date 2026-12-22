const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../public-api');

const { SERVICES, ENDPOINTS, _test } = api;

test('le catalogue expose uniquement les quatre services configurés', () => {
  assert.deepEqual(SERVICES.map(s => s.id), ['lyrics', 'voice', 'video_downloader', 'porn_downloader']);
  assert.ok(SERVICES.every(s => s.active && Array.isArray(s.permissions) && s.permissions.length));
});

test('les permissions sont strictement liées au service', () => {
  assert.equal(_test.servicePermissions('lyrics', ['lyrics:read']), true);
  assert.equal(_test.servicePermissions('lyrics', ['voice:generate']), false);
  assert.equal(_test.servicePermissions('video_downloader', ['video:info', 'video:download']), true);
  assert.equal(_test.servicePermissions('porn_downloader', ['video:download']), false);
  assert.equal(_test.servicePermissions('unknown', ['lyrics:read']), false);
});

test('les routes paramétrées sont reconnues sans mélanger vidéo et Porn', () => {
  const match = (method, path) => _test.routeConfig({ method, path });
  assert.equal(match('GET', '/api/v1/video/status/abc').service, 'video_downloader');
  assert.equal(match('GET', '/api/v1/porn/status/abc').service, 'porn_downloader');
  assert.equal(match('GET', '/api/v1/video/status/abc').permission, 'video:status');
  assert.equal(match('GET', '/api/v1/porn/stream/abc').permission, 'porn:download');
  assert.equal(match('GET', '/api/v1/video/status/abc/extra'), undefined);
});

test('les clés utilisent un hash irréversible et les expirations futures sont UTC', () => {
  assert.match(_test.hashKey('mrc-ly-test'), /^[a-f0-9]{64}$/);
  assert.notEqual(_test.hashKey('mrc-ly-test'), 'mrc-ly-test');
  assert.equal(_test.expiry(''), null);
  assert.equal(_test.expiry('not-a-date'), false);
  assert.match(_test.expiry('2099-01-01T00:00:00Z'), /^2099-01-01T00:00:00\.000Z$/);
});

test('les clés Supabase modernes ne sont jamais envoyées comme Bearer', () => {
  const secretHeaders = _test.supabaseHeaders('sb_secret_example');
  assert.equal(secretHeaders.apikey, 'sb_secret_example');
  assert.equal(secretHeaders.Authorization, undefined);
  const userHeaders = _test.supabaseHeaders('eyJ.user.jwt');
  assert.equal(userHeaders.Authorization, 'Bearer eyJ.user.jwt');
});

assert.equal(ENDPOINTS.some(e => e.path === '/api/v1/porn/download' && e.permission === 'porn:download'), true);

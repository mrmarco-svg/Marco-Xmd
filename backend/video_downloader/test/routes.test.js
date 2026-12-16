const test = require('node:test');
const assert = require('node:assert/strict');
const router = require('../routes');

const { parseSupportedUrl, buildArgs } = router._test;

test('accepte uniquement les domaines HTTPS supportés', () => {
    assert.equal(parseSupportedUrl('https://www.youtube.com/watch?v=abc').platform, 'youtube');
    assert.equal(parseSupportedUrl('https://vm.tiktok.com/abc').platform, 'tiktok');
    assert.throws(() => parseSupportedUrl('http://youtube.com/watch?v=abc'), /HTTPS/);
    assert.throws(() => parseSupportedUrl('https://youtube.com.evil.example/watch?v=abc'), /Plateforme/);
    assert.throws(() => parseSupportedUrl('https://127.0.0.1:8080/'), /URL non autorisée|Plateforme/);
});

test('construit des formats sans playlist avec limites de durée et de taille', () => {
    const args = buildArgs('youtube', '1080', '/tmp/job/media.%(ext)s', 'https://youtube.com/watch?v=abc');
    assert.ok(args.includes('--no-playlist'));
    assert.ok(args.includes('--max-filesize'));
    assert.ok(args.includes('--match-filter'));
    assert.ok(args.includes('bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best[height<=1080]/best'));
    assert.equal(buildArgs('youtube', 'mp3', '/tmp/job/media.%(ext)s', 'https://youtube.com/watch?v=abc').includes('--audio-format'), true);
});

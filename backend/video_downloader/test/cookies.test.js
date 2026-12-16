const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { prepareCookiesFile, decodeCookiesB64, COOKIE_TMP_DIR } = require('../lib/ytdlp');

const original = process.env.YOUTUBE_COOKIES_B64;
const validCookies = '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t2147483647\tSID\tauthorized-test-value\n';

function restoreEnv() {
    if (original === undefined) delete process.env.YOUTUBE_COOKIES_B64;
    else process.env.YOUTUBE_COOKIES_B64 = original;
}

test.afterEach(() => {
    restoreEnv();
    for (const file of fs.existsSync(COOKIE_TMP_DIR) ? fs.readdirSync(COOKIE_TMP_DIR) : []) {
        if (file.endsWith('.txt')) fs.rmSync(`${COOKIE_TMP_DIR}/${file}`, { force: true });
    }
});

test('cookies absents: aucune copie temporaire n’est créée', () => {
    delete process.env.YOUTUBE_COOKIES_B64;
    assert.equal(prepareCookiesFile(), null);
});

test('cookies valides: décodage base64, permissions privées et nettoyage', () => {
    process.env.YOUTUBE_COOKIES_B64 = Buffer.from(validCookies, 'utf8').toString('base64');
    assert.equal(decodeCookiesB64(process.env.YOUTUBE_COOKIES_B64), validCookies);
    const cookie = prepareCookiesFile();
    assert.ok(cookie);
    assert.equal(fs.statSync(cookie.path).mode & 0o777, 0o600);
    assert.equal(fs.statSync(cookie.path).size, Buffer.byteLength(validCookies));
    cookie.cleanup();
    assert.equal(fs.existsSync(cookie.path), false);
});

test('cookies invalides ou expirés: rejetés avant appel à yt-dlp', () => {
    process.env.YOUTUBE_COOKIES_B64 = Buffer.from('not a Netscape cookie file', 'utf8').toString('base64');
    assert.throws(() => prepareCookiesFile(), /Format de cookies/);
    process.env.YOUTUBE_COOKIES_B64 = '%%%';
    assert.throws(() => prepareCookiesFile(), /YOUTUBE_COOKIES_B64 invalide/);
});

test('copies concurrentes: chaque processus logique possède un fichier distinct', () => {
    process.env.YOUTUBE_COOKIES_B64 = Buffer.from(validCookies, 'utf8').toString('base64');
    const first = prepareCookiesFile();
    const second = prepareCookiesFile();
    assert.notEqual(first.path, second.path);
    assert.equal(fs.existsSync(first.path), true);
    assert.equal(fs.existsSync(second.path), true);
    first.cleanup();
    second.cleanup();
});

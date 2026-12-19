import { nanoid } from 'nanoid';
import {
    maxUploadSizeMbToBytes,
    resolveMaxUploadSizeMb,
    SecretTypes,
} from '../src/lib/constants.ts';
import { decryptData, encryptData, generateKey } from '../src/lib/crypto.ts';
import type { RuntimeConfig, VaultData } from '../src/lib/types.ts';
import { buildZipBytes } from '../src/lib/zip.ts';
import { createAppHandler } from './main.ts';
import {
    getVaultRedisKey,
    type VaultStoreBackend,
    VaultStoreTimeoutError,
} from './vault-store.ts';

function assert(cond: unknown, msg = 'Assertion failed'): asserts cond {
    if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertEquals<T>(actual: T, expected: T, msg?: string): void {
    if (actual !== expected) {
        throw new Error(
            `${msg ?? 'Values differ'}: expected ${JSON.stringify(expected)}, got ${
                JSON.stringify(actual)
            }`,
        );
    }
}

const TEST_INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>One-Look</title>
    <!--ONE_LOOK_HEAD-->
    <link rel="icon" href="/favicon.ico" type="image/x-icon" />
    <!--ONE_LOOK_CONFIG-->
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

async function createTestDistFixture() {
    const tmpDir = await Deno.makeTempDir({ prefix: 'one-look-test-' });
    const distDir = `${tmpDir}/dist`;
    await Deno.mkdir(`${distDir}/assets`, { recursive: true });
    await Deno.writeTextFile(`${tmpDir}/secret.txt`, 'TOP_SECRET_OUTSIDE_DIST');
    await Deno.writeTextFile(`${distDir}/index.html`, TEST_INDEX_HTML);
    await Deno.writeTextFile(`${distDir}/icon.webp`, 'RIFFWEBP');
    await Deno.writeTextFile(`${distDir}/favicon.ico`, 'ICO');
    await Deno.writeTextFile(`${distDir}/assets/app.js`, 'console.log("ok");');
    return {
        tmpDir,
        distRoot: new URL(`file://${distDir}/`),
        cleanup: () => Deno.remove(tmpDir, { recursive: true }),
    };
}

function createFakeVaultStore() {
    const records = new Map<string, { data: VaultData; ttlSeconds: number }>();
    let burnCalls = 0;

    const store: VaultStoreBackend = {
        storeSecret(data: VaultData, ttlSeconds: number): Promise<string> {
            const id = nanoid(10);
            records.set(id, { data, ttlSeconds });
            return Promise.resolve(id);
        },
        burnSecret(id: string): Promise<VaultData | null> {
            burnCalls += 1;
            const entry = records.get(id);
            if (!entry) return Promise.resolve(null);
            records.delete(id);
            return Promise.resolve(entry.data);
        },
    };

    return {
        store,
        getRecord: (id: string) => records.get(id),
        getBurnCalls: () => burnCalls,
    };
}

function extractRuntimeConfig(html: string): RuntimeConfig {
    const match = /<script id="one-look-config" type="application\/json">([^<]+)<\/script>/.exec(
        html,
    );
    assert(match, 'expected one-look-config script tag in HTML');
    return JSON.parse(match[1]) as RuntimeConfig;
}

Deno.test('upload size limit resolution and Redis key format', () => {
    assertEquals(resolveMaxUploadSizeMb(undefined), 3);
    assertEquals(resolveMaxUploadSizeMb(''), 3);
    assertEquals(resolveMaxUploadSizeMb('abc'), 3);
    assertEquals(resolveMaxUploadSizeMb(Number.POSITIVE_INFINITY), 3);
    assertEquals(resolveMaxUploadSizeMb('0'), 1);
    assertEquals(resolveMaxUploadSizeMb('-5'), 1);
    assertEquals(resolveMaxUploadSizeMb('10'), 10);
    assertEquals(resolveMaxUploadSizeMb('2.5'), 2.5);
    assertEquals(maxUploadSizeMbToBytes(3), 3 * 1024 * 1024);
    assertEquals(getVaultRedisKey('abc1234567'), 'onelook:abc1234567');
});

Deno.test('AES-256-GCM crypto and PKZIP builder round-trip', async () => {
    const key = await generateKey();
    const plaintext = 'Top secret — 中文 + emoji 🔐\nline 2';
    const encrypted = await encryptData(plaintext, key);
    assert(encrypted.iv.length > 0 && encrypted.data.length > 0);
    const decrypted = await decryptData(encrypted.data, encrypted.iv, key);
    assertEquals(decrypted, plaintext);

    const zipBytes = buildZipBytes([
        { name: '../nested/report.txt', bytes: new TextEncoder().encode('hello') },
        { name: 'report.txt', bytes: new TextEncoder().encode('duplicate') },
    ]);
    // PKZIP local file header magic: PK\x03\x04
    assertEquals(zipBytes[0], 0x50);
    assertEquals(zipBytes[1], 0x4b);
    assertEquals(zipBytes[2], 0x03);
    assertEquals(zipBytes[3], 0x04);
});

Deno.test('HTTP handler end-to-end (vault, burn, validation, runtime config, WeChat, security)', async () => {
    const fixture = await createTestDistFixture();
    const fake = createFakeVaultStore();

    try {
        const handler = createAppHandler({
            store: fake.store,
            distRoot: fixture.distRoot,
            maxUploadSizeMb: 1,
        });
        const req = (path: string, init?: RequestInit) =>
            handler(new Request(`http://localhost:3000${path}`, init));

        // 1. Create and burn secret (atomic single read)
        const createRes = await req('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                iv: 'test-iv-12345678',
                secretType: SecretTypes.TEXT,
                data: 'ciphertext-payload',
                ttl: 600,
            }),
        });
        assertEquals(createRes.status, 200);
        assertEquals(
            createRes.headers.get('cache-control'),
            'private, no-store, max-age=0, must-revalidate',
        );
        const { id } = await createRes.json() as { id: string };
        assertEquals(id.length, 10);
        assertEquals(fake.getRecord(id)?.ttlSeconds, 600);

        const firstBurn = await req('/api/burn', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id }),
        });
        assertEquals(firstBurn.status, 200);
        const burnedPayload = await firstBurn.json() as VaultData;
        assertEquals(burnedPayload.iv, 'test-iv-12345678');
        assertEquals(burnedPayload.secretType, SecretTypes.TEXT);
        assertEquals(burnedPayload.data, 'ciphertext-payload');

        const secondBurn = await req('/api/burn', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id }),
        });
        assertEquals(secondBurn.status, 404);

        // 2. Default TTL when omitted & validation errors
        const defaultTtlRes = await req('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                iv: 'iv-default-ttl',
                secretType: SecretTypes.FILE,
                data: 'file-cipher',
            }),
        });
        assertEquals(defaultTtlRes.status, 200);
        const { id: fileId } = await defaultTtlRes.json() as { id: string };
        assertEquals(fake.getRecord(fileId)?.ttlSeconds, 24 * 60 * 60);

        const badTtlRes = await req('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                iv: 'iv',
                secretType: SecretTypes.TEXT,
                data: 'abc',
                ttl: 999999,
            }),
        });
        assertEquals(badTtlRes.status, 400);

        const floatTtlRes = await req('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                iv: 'iv',
                secretType: SecretTypes.TEXT,
                data: 'abc',
                ttl: 60.5,
            }),
        });
        assertEquals(floatTtlRes.status, 400);

        const badTypeRes = await req('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                iv: 'iv',
                secretType: 'unknown',
                data: 'abc',
                ttl: 600,
            }),
        });
        assertEquals(badTypeRes.status, 400);

        const invalidJsonRes = await req('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{broken',
        });
        assertEquals(invalidJsonRes.status, 400);

        // 3. Oversized payload rejected via streaming limit AND data length guard (maxUploadSizeMb = 1 -> 2 MiB max data)
        const overDataLimitRes = await req('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                iv: 'iv',
                secretType: SecretTypes.FILE,
                data: 'a'.repeat(2 * 1024 * 1024 + 1),
                ttl: 600,
            }),
        });
        assertEquals(overDataLimitRes.status, 413);

        // Streamed oversized body without Content-Length header
        const chunk = new Uint8Array(64 * 1024).fill(0x61);
        const oversizedStream = new ReadableStream<Uint8Array>({
            start(controller) {
                for (let i = 0; i < 40; i += 1) {
                    controller.enqueue(chunk);
                }
                controller.close();
            },
        });
        const streamedTooLarge = await req('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: oversizedStream,
        });
        assertEquals(streamedTooLarge.status, 413);

        // 4. /api/burn rejects invalid IDs without hitting store
        const burnCallsBefore = fake.getBurnCalls();
        const missingIdRes = await req('/api/burn', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        assertEquals(missingIdRes.status, 400);

        const badIdRes = await req('/api/burn', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: '../admin:secret' }),
        });
        assertEquals(badIdRes.status, 404);
        assertEquals(fake.getBurnCalls(), burnCallsBefore);

        // 5. Method not allowed responses include Allow header
        const vaultGet = await req('/api/vault', { method: 'GET' });
        assertEquals(vaultGet.status, 405);
        assertEquals(vaultGet.headers.get('allow'), 'POST');

        const burnGet = await req('/api/burn', { method: 'GET' });
        assertEquals(burnGet.status, 405);
        assertEquals(burnGet.headers.get('allow'), 'POST');

        const homePost = await req('/', { method: 'POST' });
        assertEquals(homePost.status, 405);
        assertEquals(homePost.headers.get('allow'), 'GET, HEAD');

        // 6. Home HTML injects runtime config and does not set noindex
        const homeRes = await req('/');
        assertEquals(homeRes.status, 200);
        const homeHtml = await homeRes.text();
        assert(!homeHtml.includes('noindex'), 'home page should be indexable');
        const homeConfig = extractRuntimeConfig(homeHtml);
        assertEquals(homeConfig.maxUploadSizeMb, 1);
        assertEquals(homeConfig.wechatIntercept, false);

        const homeHead = await req('/', { method: 'HEAD' });
        assertEquals(homeHead.status, 200);
        assertEquals(await homeHead.text(), '');
        assert(Number(homeHead.headers.get('content-length')) > 0);

        // 7. Secret page: normal browser vs WeChat intercept (no cache leakage)
        const normalSecretRes = await req('/s/abc1234567', {
            headers: { 'User-Agent': 'Mozilla/5.0 Safari/605.1.15' },
        });
        assertEquals(normalSecretRes.status, 200);
        assertEquals(normalSecretRes.headers.get('vary'), 'User-Agent');
        assertEquals(
            normalSecretRes.headers.get('cache-control'),
            'private, no-store, max-age=0, must-revalidate',
        );
        const normalSecretHtml = await normalSecretRes.text();
        assert(normalSecretHtml.includes('noindex, nofollow'));
        assertEquals(extractRuntimeConfig(normalSecretHtml).wechatIntercept, false);

        const wechatSecretRes = await req('/s/abc1234567', {
            headers: {
                'User-Agent':
                    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MicroMessenger/8.0.40',
            },
        });
        assertEquals(wechatSecretRes.status, 200);
        assertEquals(wechatSecretRes.headers.get('vary'), 'User-Agent');
        assertEquals(wechatSecretRes.headers.get('cdn-cache-control'), 'no-store');
        assertEquals(wechatSecretRes.headers.get('surrogate-control'), 'no-store');
        const wechatSecretHtml = await wechatSecretRes.text();
        assert(wechatSecretHtml.includes('noindex, nofollow'));
        assertEquals(extractRuntimeConfig(wechatSecretHtml).wechatIntercept, true);

        const nestedNormalRes = await req('/s/a/b', {
            headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        assertEquals(nestedNormalRes.status, 404);

        const nestedWechatRes = await req('/s/a/b', {
            headers: { 'User-Agent': 'MicroMessenger/8.0' },
        });
        assertEquals(nestedWechatRes.status, 200);
        assertEquals(extractRuntimeConfig(await nestedWechatRes.text()).wechatIntercept, true);

        const wechatRouteRes = await req('/wechat');
        assertEquals(wechatRouteRes.status, 200);
        assertEquals(extractRuntimeConfig(await wechatRouteRes.text()).wechatIntercept, true);

        // 7b. robots.txt and sitemap.xml (GET, HEAD, 405, X-Forwarded-Proto)
        const robotsRes = await handler(
            new Request('http://one-look.example/robots.txt', {
                headers: { 'X-Forwarded-Proto': 'https, http' },
            }),
        );
        assertEquals(robotsRes.status, 200);
        assertEquals(robotsRes.headers.get('content-type'), 'text/plain; charset=utf-8');
        const robotsTxt = await robotsRes.text();
        assert(robotsTxt.includes('Content-Signal: ai-train=no, search=yes, ai-input=yes'));
        assert(robotsTxt.includes('User-agent: OAI-SearchBot'));
        assert(robotsTxt.includes('User-agent: GPTBot'));
        assert(robotsTxt.includes('Disallow: /s/'));
        assert(robotsTxt.includes('Disallow: /api/'));
        assert(robotsTxt.includes('Disallow: /wechat'));
        assert(robotsTxt.includes('Sitemap: https://one-look.example/sitemap.xml'));

        const robotsHead = await req('/robots.txt', { method: 'HEAD' });
        assertEquals(robotsHead.status, 200);
        assertEquals(await robotsHead.text(), '');
        assert(Number(robotsHead.headers.get('content-length')) > 0);

        const robotsPost = await req('/robots.txt', { method: 'POST' });
        assertEquals(robotsPost.status, 405);
        assertEquals(robotsPost.headers.get('allow'), 'GET, HEAD');

        const sitemapRes = await handler(
            new Request('http://one-look.example/sitemap.xml', {
                headers: { 'X-Forwarded-Proto': 'https' },
            }),
        );
        assertEquals(sitemapRes.status, 200);
        assertEquals(sitemapRes.headers.get('content-type'), 'application/xml; charset=utf-8');
        const sitemapXml = await sitemapRes.text();
        assert(sitemapXml.includes('<loc>https://one-look.example/</loc>'));

        // Reject invalid X-Forwarded-Proto and fall back to request URL protocol
        const badProtoSitemap = await handler(
            new Request('http://one-look.example/sitemap.xml', {
                headers: { 'X-Forwarded-Proto': 'javascript' },
            }),
        );
        assert((await badProtoSitemap.text()).includes('<loc>http://one-look.example/</loc>'));

        const sitemapHead = await req('/sitemap.xml', { method: 'HEAD' });
        assertEquals(sitemapHead.status, 200);
        assertEquals(await sitemapHead.text(), '');

        const sitemapPost = await req('/sitemap.xml', { method: 'POST' });
        assertEquals(sitemapPost.status, 405);
        assertEquals(sitemapPost.headers.get('allow'), 'GET, HEAD');

        // 8. Static assets & path traversal hardening
        const webpRes = await req('/icon.webp');
        assertEquals(webpRes.status, 200);
        assertEquals(webpRes.headers.get('content-type'), 'image/webp');
        assertEquals(webpRes.headers.get('cache-control'), 'public, max-age=3600');

        const assetRes = await req('/assets/app.js');
        assertEquals(assetRes.status, 200);
        assertEquals(assetRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');

        const assetHead = await req('/assets/app.js', { method: 'HEAD' });
        assertEquals(assetHead.status, 200);
        assertEquals(await assetHead.text(), '');

        assertEquals((await req('/index.html')).status, 404);
        assertEquals((await req('/%2e%2e/secret.txt')).status, 404);
        assertEquals((await req('/..%2fsecret.txt')).status, 404);
        assertEquals((await req('/%2e%2e%2fsecret.txt')).status, 404);
        assertEquals((await req('/assets/%00')).status, 404);
        assertEquals((await req('/assets%5capp.js')).status, 404);
        assertEquals((await req('/does-not-exist')).status, 404);
    } finally {
        await fixture.cleanup();
    }
});

Deno.test('HTTP handler returns 503 when Redis store times out', async () => {
    const fixture = await createTestDistFixture();
    const timeoutStore: VaultStoreBackend = {
        storeSecret() {
            return Promise.reject(new VaultStoreTimeoutError());
        },
        burnSecret() {
            return Promise.reject(new VaultStoreTimeoutError());
        },
    };

    try {
        const handler = createAppHandler({
            store: timeoutStore,
            distRoot: fixture.distRoot,
            maxUploadSizeMb: 3,
        });

        const storeRes = await handler(
            new Request('http://localhost:3000/api/vault', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    iv: 'iv-timeout',
                    secretType: SecretTypes.TEXT,
                    data: 'payload',
                    ttl: 600,
                }),
            }),
        );
        assertEquals(storeRes.status, 503);

        const burnRes = await handler(
            new Request('http://localhost:3000/api/burn', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'abc1234567' }),
            }),
        );
        assertEquals(burnRes.status, 503);
    } finally {
        await fixture.cleanup();
    }
});

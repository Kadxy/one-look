import {
    MAX_TTL_SECONDS,
    maxUploadSizeMbToBytes,
    MIN_TTL_SECONDS,
    resolveMaxUploadSizeMb,
    SecretTypes,
} from '../src/lib/constants.ts';
import type { BurnResponse, RuntimeConfig, VaultRequestPayload } from '../src/lib/types.ts';
import {
    createDefaultVaultStore,
    type VaultStoreBackend,
    VaultStoreTimeoutError,
} from './vault-store.ts';

const SECRET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SECRET_PAGE_PATTERN = /^\/s\/([^/]+)\/?$/;
const WECHAT_UA_PATTERN = /MicroMessenger/i;
const MAX_IV_LENGTH = 256;
const MAX_BURN_BODY_BYTES = 4 * 1024;
const VAULT_BODY_OVERHEAD_BYTES = 16 * 1024;

const NO_STORE_HEADERS: Record<string, string> = {
    'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
    'CDN-Cache-Control': 'no-store',
    'Surrogate-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
};

const CONTENT_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.json': 'application/json; charset=utf-8',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.txt': 'text/plain; charset=utf-8',
};

function jsonResponse(
    body: unknown,
    status = 200,
    extraHeaders?: Record<string, string>,
): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            ...NO_STORE_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            ...extraHeaders,
        },
    });
}

function textResponse(
    body: string,
    status = 200,
    extraHeaders?: Record<string, string>,
): Response {
    return new Response(body, {
        status,
        headers: {
            ...NO_STORE_HEADERS,
            'Content-Type': 'text/plain; charset=utf-8',
            ...extraHeaders,
        },
    });
}

function methodNotAllowed(allow: string): Response {
    return textResponse('Method Not Allowed\n', 405, { Allow: allow });
}

function getContentType(path: string): string {
    const dot = path.lastIndexOf('.');
    if (dot === -1) return 'application/octet-stream';
    const ext = path.slice(dot).toLowerCase();
    return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

function resolveRequestOrigin(request: Request, url: URL): string {
    const forwardedProto = request.headers.get('x-forwarded-proto')
        ?.split(',')[0]
        ?.trim()
        .toLowerCase();
    const protocol = forwardedProto === 'http' || forwardedProto === 'https'
        ? `${forwardedProto}:`
        : url.protocol;
    return `${protocol}//${url.host}`;
}

function buildRobotsTxt(origin: string): string {
    return [
        'User-agent: *',
        'Content-Signal: ai-train=no, search=yes, ai-input=yes',
        'Allow: /',
        'Disallow: /api/',
        'Disallow: /s/',
        'Disallow: /wechat',
        '',
        'User-agent: OAI-SearchBot',
        'User-agent: Claude-SearchBot',
        'User-agent: PerplexityBot',
        'User-agent: Amzn-SearchBot',
        'User-agent: DuckAssistBot',
        'User-agent: Meta-WebIndexer',
        'Allow: /',
        'Disallow: /api/',
        'Disallow: /s/',
        'Disallow: /wechat',
        '',
        'User-agent: GPTBot',
        'User-agent: ClaudeBot',
        'User-agent: Claude-Web',
        'User-agent: Google-Extended',
        'User-agent: Applebot-Extended',
        'User-agent: CCBot',
        'User-agent: Bytespider',
        'User-agent: Amazonbot',
        'Disallow: /',
        '',
        `Sitemap: ${origin}/sitemap.xml`,
        '',
    ].join('\n');
}

function buildSitemapXml(origin: string): string {
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        '  <url>',
        `    <loc>${origin}/</loc>`,
        '  </url>',
        '</urlset>',
        '',
    ].join('\n');
}

function ensureTrailingSlash(url: URL): URL {
    return url.pathname.endsWith('/') ? url : new URL(`${url.href}/`);
}

function serializeInlineJson(value: unknown): string {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

class RequestTooLargeError extends Error {}

async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
    const rawContentLength = request.headers.get('content-length');
    if (rawContentLength !== null) {
        const parsedLength = Number(rawContentLength);
        if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
            throw new RequestTooLargeError('Request too large');
        }
    }

    if (!request.body) {
        throw new SyntaxError('Missing request body');
    }

    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
            try {
                await reader.cancel();
            } catch {
                // Ignore stream cancellation failures and still report 413.
            }
            throw new RequestTooLargeError('Request too large');
        }
        chunks.push(value);
    }

    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return JSON.parse(new TextDecoder().decode(bytes));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function resolveMaxUploadSizeMbFromEnv(): number {
    return resolveMaxUploadSizeMb(
        Deno.env.get('MAX_UPLOAD_SIZE_MB') ?? Deno.env.get('NEXT_PUBLIC_MAX_UPLOAD_SIZE_MB'),
    );
}

export interface AppOptions {
    store?: VaultStoreBackend;
    distRoot?: URL;
    maxUploadSizeMb?: number;
}

export function createAppHandler(options: AppOptions = {}) {
    const store = options.store ?? createDefaultVaultStore();
    const distRoot = ensureTrailingSlash(options.distRoot ?? new URL('../dist/', import.meta.url));
    const maxUploadSizeMb = options.maxUploadSizeMb !== undefined
        ? resolveMaxUploadSizeMb(options.maxUploadSizeMb)
        : resolveMaxUploadSizeMbFromEnv();
    const maxFileSizeBytes = maxUploadSizeMbToBytes(maxUploadSizeMb);
    // Files are binary-packed, AES-256-GCM encrypted, then URL-safe base64-encoded
    // (legacy payloads were ~1.8x larger), so allow 2x headroom on `data`.
    const maxDataLength = maxFileSizeBytes * 2;
    const maxVaultBodyBytes = maxDataLength + VAULT_BODY_OVERHEAD_BYTES;
    const textEncoder = new TextEncoder();
    let cachedIndexHtml: string | null = null;

    async function loadIndexHtml(): Promise<string> {
        if (cachedIndexHtml !== null) return cachedIndexHtml;
        const bytes = await Deno.readFile(new URL('index.html', distRoot));
        cachedIndexHtml = new TextDecoder().decode(bytes);
        return cachedIndexHtml;
    }

    async function handleCreateVault(request: Request): Promise<Response> {
        let rawBody: unknown;
        try {
            rawBody = await readJsonBody(request, maxVaultBodyBytes);
        } catch (error) {
            if (error instanceof RequestTooLargeError) {
                return jsonResponse({ error: 'payload too large' }, 413);
            }
            if (error instanceof SyntaxError) {
                return jsonResponse({ error: 'invalid JSON body' }, 400);
            }
            console.error('Vault read error:', error);
            return jsonResponse({ error: 'Failed to save' }, 500);
        }

        if (!isPlainObject(rawBody)) {
            return jsonResponse({ error: 'invalid JSON body' }, 400);
        }

        const body = rawBody as Partial<VaultRequestPayload>;
        const { iv, secretType, data } = body;
        const ttl = body.ttl === undefined ? MAX_TTL_SECONDS : body.ttl;

        if (
            typeof iv !== 'string'
            || iv.length === 0
            || iv.length > MAX_IV_LENGTH
            || typeof data !== 'string'
            || data.length === 0
            || (secretType !== SecretTypes.TEXT && secretType !== SecretTypes.FILE)
        ) {
            return jsonResponse({ error: 'iv, secretType, and data required' }, 400);
        }

        if (data.length > maxDataLength) {
            return jsonResponse({ error: 'payload too large' }, 413);
        }

        if (
            typeof ttl !== 'number'
            || !Number.isInteger(ttl)
            || ttl < MIN_TTL_SECONDS
            || ttl > MAX_TTL_SECONDS
        ) {
            return jsonResponse({ error: 'invalid ttl' }, 400);
        }

        try {
            const id = await store.storeSecret({ iv, secretType, data }, ttl);
            return jsonResponse({ id });
        } catch (error) {
            if (error instanceof VaultStoreTimeoutError) {
                return jsonResponse({ error: 'Storage service timed out' }, 503);
            }
            console.error('Store Error:', error);
            return jsonResponse({ error: 'Failed to save' }, 500);
        }
    }

    async function handleBurnVault(request: Request): Promise<Response> {
        let rawBody: unknown;
        try {
            rawBody = await readJsonBody(request, MAX_BURN_BODY_BYTES);
        } catch (error) {
            if (error instanceof RequestTooLargeError) {
                return jsonResponse({ error: 'payload too large' }, 413);
            }
            if (error instanceof SyntaxError) {
                return jsonResponse({ error: 'invalid JSON body' }, 400);
            }
            console.error('Burn read error:', error);
            return jsonResponse({ error: 'Internal Error' }, 500);
        }

        if (!isPlainObject(rawBody)) {
            return jsonResponse({ error: 'ID required' }, 400);
        }

        const id = rawBody.id;
        if (typeof id !== 'string' || id.length === 0) {
            return jsonResponse({ error: 'ID required' }, 400);
        }

        if (!SECRET_ID_PATTERN.test(id)) {
            return jsonResponse(
                { error: 'Secret not found or already destroyed' },
                404,
            );
        }

        try {
            const data = await store.burnSecret(id);
            if (!data) {
                return jsonResponse(
                    { error: 'Secret not found or already destroyed' },
                    404,
                );
            }
            return jsonResponse(data as BurnResponse);
        } catch (error) {
            if (error instanceof VaultStoreTimeoutError) {
                return jsonResponse({ error: 'Storage service timed out' }, 503);
            }
            console.error('View Error:', error);
            return jsonResponse({ error: 'Internal Error' }, 500);
        }
    }

    async function serveHtmlPage(pageOptions: {
        isSecretRoute: boolean;
        wechatIntercept: boolean;
        isHead: boolean;
    }): Promise<Response> {
        let template: string;
        try {
            template = await loadIndexHtml();
        } catch {
            return textResponse('Frontend not built. Run `deno task build` first.\n', 503);
        }

        const extraHead = pageOptions.isSecretRoute
            ? '<meta name="robots" content="noindex, nofollow" />'
            : '';
        const runtimeConfig: RuntimeConfig = {
            maxUploadSizeMb,
            wechatIntercept: pageOptions.wechatIntercept,
        };
        const configScript = `<script id="one-look-config" type="application/json">${
            serializeInlineJson(runtimeConfig)
        }</script>`;

        const html = template
            .replace('<!--ONE_LOOK_HEAD-->', () => extraHead)
            .replace('<!--ONE_LOOK_CONFIG-->', () => configScript);

        const encodedBytes = textEncoder.encode(html);
        return new Response(pageOptions.isHead ? null : encodedBytes, {
            status: 200,
            headers: {
                ...NO_STORE_HEADERS,
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Length': String(encodedBytes.byteLength),
                'Vary': 'User-Agent',
            },
        });
    }

    async function serveStaticFile(pathname: string, isHead = false): Promise<Response | null> {
        let decodedPathname: string;
        try {
            decodedPathname = decodeURIComponent(pathname);
        } catch {
            return null;
        }

        if (decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
            return null;
        }

        const stripped = decodedPathname.replace(/^\/+/, '');
        if (!stripped) return null;

        const segments = stripped.split('/');
        if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
            return null;
        }

        const cleanPath = segments.join('/');
        if (cleanPath === 'index.html') {
            return null;
        }

        const encodedRelPath = segments.map((seg) => encodeURIComponent(seg)).join('/');

        try {
            const fileUrl = new URL(encodedRelPath, distRoot);
            if (!fileUrl.href.startsWith(distRoot.href)) return null;

            const stat = await Deno.stat(fileUrl);
            if (!stat.isFile) return null;

            const isImmutableAsset = segments[0] === 'assets';
            const headers: Record<string, string> = {
                'Content-Type': getContentType(cleanPath),
                'Content-Length': String(stat.size),
                'Cache-Control': isImmutableAsset
                    ? 'public, max-age=31536000, immutable'
                    : 'public, max-age=3600',
                'X-Content-Type-Options': 'nosniff',
            };

            if (isHead) {
                return new Response(null, { status: 200, headers });
            }

            const bytes = await Deno.readFile(fileUrl);
            headers['Content-Length'] = String(bytes.byteLength);
            return new Response(bytes, { status: 200, headers });
        } catch {
            return null;
        }
    }

    return async function handleRequest(request: Request): Promise<Response> {
        const url = new URL(request.url);
        const { pathname } = url;
        const { method } = request;
        const isHead = method === 'HEAD';

        // 1. Store encrypted secret API
        if (pathname === '/api/vault') {
            if (method !== 'POST') return methodNotAllowed('POST');
            return await handleCreateVault(request);
        }

        // 2. Burn & retrieve secret API
        if (pathname === '/api/burn') {
            if (method !== 'POST') return methodNotAllowed('POST');
            return await handleBurnVault(request);
        }

        // 3. Home page
        if (pathname === '/') {
            if (method !== 'GET' && !isHead) return methodNotAllowed('GET, HEAD');
            return await serveHtmlPage({
                isSecretRoute: false,
                wechatIntercept: false,
                isHead,
            });
        }

        // 4. Secret view & WeChat intercept (/s/*)
        if (pathname.startsWith('/s/')) {
            const isWeChat = WECHAT_UA_PATTERN.test(request.headers.get('user-agent') ?? '');
            const isSingleSegmentSecret = SECRET_PAGE_PATTERN.test(pathname);
            if (!isWeChat && !isSingleSegmentSecret) {
                return textResponse('Not Found\n', 404);
            }
            if (method !== 'GET' && !isHead) return methodNotAllowed('GET, HEAD');
            return await serveHtmlPage({
                isSecretRoute: true,
                wechatIntercept: isWeChat,
                isHead,
            });
        }

        // 5. Direct /wechat intercept preview route
        if (pathname === '/wechat' || pathname === '/wechat/') {
            if (method !== 'GET' && !isHead) return methodNotAllowed('GET, HEAD');
            return await serveHtmlPage({
                isSecretRoute: true,
                wechatIntercept: true,
                isHead,
            });
        }

        // 5b. robots.txt and sitemap.xml
        if (pathname === '/robots.txt') {
            if (method !== 'GET' && !isHead) return methodNotAllowed('GET, HEAD');
            const body = textEncoder.encode(buildRobotsTxt(resolveRequestOrigin(request, url)));
            return new Response(isHead ? null : body, {
                status: 200,
                headers: {
                    'Content-Type': 'text/plain; charset=utf-8',
                    'Content-Length': String(body.byteLength),
                    'Cache-Control': 'public, max-age=3600',
                    'Vary': 'Host, X-Forwarded-Proto',
                    'X-Content-Type-Options': 'nosniff',
                },
            });
        }

        if (pathname === '/sitemap.xml') {
            if (method !== 'GET' && !isHead) return methodNotAllowed('GET, HEAD');
            const body = textEncoder.encode(buildSitemapXml(resolveRequestOrigin(request, url)));
            return new Response(isHead ? null : body, {
                status: 200,
                headers: {
                    'Content-Type': 'application/xml; charset=utf-8',
                    'Content-Length': String(body.byteLength),
                    'Cache-Control': 'public, max-age=3600',
                    'Vary': 'Host, X-Forwarded-Proto',
                    'X-Content-Type-Options': 'nosniff',
                },
            });
        }

        // 6. Static assets from dist/
        if (method === 'GET' || isHead) {
            const asset = await serveStaticFile(pathname, isHead);
            if (asset) return asset;
        }

        return textResponse('Not Found\n', 404);
    };
}

function resolvePort(): number {
    const raw = Deno.env.get('PORT')?.trim();
    if (!raw) return 3000;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`Invalid PORT environment variable: ${raw}`);
    }
    return parsed;
}

function resolveHostname(): string {
    return Deno.env.get('HOSTNAME')?.trim() || '0.0.0.0';
}

if (import.meta.main) {
    const port = resolvePort();
    const hostname = resolveHostname();
    const maxUploadSizeMb = resolveMaxUploadSizeMbFromEnv();
    const store = createDefaultVaultStore();
    const handler = createAppHandler({ store, maxUploadSizeMb });

    const server = Deno.serve(
        {
            port,
            hostname,
            onListen({ hostname: boundHost, port: boundPort }) {
                console.log(
                    `One-Look (Deno) listening on http://${boundHost}:${boundPort} [maxUploadSizeMb=${maxUploadSizeMb}]`,
                );
            },
        },
        handler,
    );

    let shuttingDown = false;
    const shutdown = () => {
        if (shuttingDown) return;
        shuttingDown = true;
        void server.shutdown().finally(() => {
            void store.close?.();
        });
    };

    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        try {
            Deno.addSignalListener(signal, shutdown);
        } catch {
            // Signal not supported on current platform (e.g. SIGTERM on Windows).
        }
    }
}

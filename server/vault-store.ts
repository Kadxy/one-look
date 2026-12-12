import { nanoid } from 'nanoid';
import {
    AbortError,
    ConnectionTimeoutError,
    createClient,
    SocketTimeoutError,
    TimeoutError,
} from 'redis';
import { SecretTypes } from '../src/lib/constants.ts';
import type { VaultData } from '../src/lib/types.ts';

const MAX_ID_ATTEMPTS = 10;
const REDIS_TIMEOUT_MS = 5_000;
const REDIS_KEY_PREFIX = 'onelook';

export class VaultStoreTimeoutError extends Error {
    constructor() {
        super('Vault store timed out');
        this.name = 'VaultStoreTimeoutError';
    }
}

export interface VaultStoreBackend {
    storeSecret(data: VaultData, ttlSeconds: number): Promise<string>;
    burnSecret(id: string): Promise<VaultData | null>;
    close?(): Promise<void>;
}

export function getVaultRedisKey(id: string): string {
    return `${REDIS_KEY_PREFIX}:${id}`;
}

function isVaultData(value: unknown): value is VaultData {
    if (!value || typeof value !== 'object') return false;
    const record = value as Record<string, unknown>;
    return (
        typeof record.iv === 'string'
        && record.iv.length > 0
        && typeof record.data === 'string'
        && record.data.length > 0
        && (record.secretType === SecretTypes.TEXT || record.secretType === SecretTypes.FILE)
    );
}

function normalizeRedisError(error: unknown): never {
    if (error instanceof VaultStoreTimeoutError) {
        throw error;
    }
    if (
        error instanceof AbortError
        || error instanceof ConnectionTimeoutError
        || error instanceof SocketTimeoutError
        || error instanceof TimeoutError
        || (
            error instanceof Error
            && (error.name === 'AbortError' || error.name === 'TimeoutError')
        )
    ) {
        throw new VaultStoreTimeoutError();
    }

    throw error;
}

function withCommandTimeout<T>(promise: Promise<T>, timeoutMs = REDIS_TIMEOUT_MS): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new VaultStoreTimeoutError());
        }, timeoutMs);
        Deno.unrefTimer(timer);

        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (err) => {
                clearTimeout(timer);
                reject(err);
            },
        );
    });
}

export function createRedisVaultStore(url: string): VaultStoreBackend {
    const client = createClient({
        url,
        disableOfflineQueue: true,
        socket: {
            connectTimeout: REDIS_TIMEOUT_MS,
            reconnectStrategy: false,
        },
    });

    client.on('error', (error: unknown) => {
        console.error('Redis error:', error);
    });

    let connectPromise: Promise<void> | null = null;

    async function getClient() {
        if (connectPromise) {
            await connectPromise;
        } else if (!client.isOpen) {
            connectPromise = client
                .connect()
                .then(() => undefined)
                .finally(() => {
                    connectPromise = null;
                });
            await connectPromise;
        }
        return client;
    }

    return {
        async storeSecret(data: VaultData, ttlSeconds: number): Promise<string> {
            let redis: Awaited<ReturnType<typeof getClient>>;
            try {
                redis = await getClient();
            } catch (error) {
                normalizeRedisError(error);
            }

            const timedRedis = redis.withAbortSignal(AbortSignal.timeout(REDIS_TIMEOUT_MS));
            const serialized = JSON.stringify({
                iv: data.iv,
                secretType: data.secretType,
                data: data.data,
            });

            for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
                const id = nanoid(10);
                let result: string | null;

                try {
                    result = await withCommandTimeout(
                        timedRedis.set(getVaultRedisKey(id), serialized, {
                            EX: ttlSeconds,
                            NX: true,
                        }),
                    );
                } catch (error) {
                    normalizeRedisError(error);
                }

                if (result === 'OK') {
                    return id;
                }
            }

            throw new Error('Could not allocate a unique secret ID');
        },

        async burnSecret(id: string): Promise<VaultData | null> {
            let raw: string | null;

            try {
                const redis = await getClient();
                const timedRedis = redis.withAbortSignal(AbortSignal.timeout(REDIS_TIMEOUT_MS));
                raw = await withCommandTimeout(timedRedis.getDel(getVaultRedisKey(id)));
            } catch (error) {
                normalizeRedisError(error);
            }

            if (raw === null) {
                return null;
            }

            const parsed = JSON.parse(raw) as unknown;
            if (!isVaultData(parsed)) {
                throw new Error('Stored secret payload is malformed');
            }

            return parsed;
        },

        async close() {
            if (client.isOpen) {
                await client.quit();
            }
        },
    };
}

export function createDefaultVaultStore(): VaultStoreBackend {
    const redisUrl = Deno.env.get('REDIS_URL')?.trim();
    if (!redisUrl) {
        throw new Error('REDIS_URL environment variable is required');
    }
    return createRedisVaultStore(redisUrl);
}

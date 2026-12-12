import {
    DEFAULT_MAX_UPLOAD_SIZE_MB,
    maxUploadSizeMbToBytes,
    resolveMaxUploadSizeMb,
} from './constants.ts';
import type { RuntimeConfig } from './types.ts';

let cachedConfig: RuntimeConfig | null = null;

export function getRuntimeConfig(): RuntimeConfig {
    if (cachedConfig) return cachedConfig;

    const fallback: RuntimeConfig = {
        maxUploadSizeMb: DEFAULT_MAX_UPLOAD_SIZE_MB,
        wechatIntercept: false,
    };

    if (typeof document === 'undefined') {
        return fallback;
    }

    const el = document.getElementById('one-look-config');
    if (!el?.textContent) {
        cachedConfig = fallback;
        return cachedConfig;
    }

    try {
        const parsed = JSON.parse(el.textContent) as Partial<RuntimeConfig>;
        cachedConfig = {
            maxUploadSizeMb: resolveMaxUploadSizeMb(parsed.maxUploadSizeMb),
            wechatIntercept: parsed.wechatIntercept === true,
        };
    } catch {
        cachedConfig = fallback;
    }

    return cachedConfig;
}

export function getMaxFileSizeBytes(): number {
    return maxUploadSizeMbToBytes(getRuntimeConfig().maxUploadSizeMb);
}

export const TTL_OPTIONS = [
    { label: '10 min', value: 10 * 60 },
    { label: '30 min', value: 30 * 60 },
    { label: '60 min', value: 60 * 60 },
    { label: '12 hr', value: 12 * 60 * 60 },
    { label: '24 hr', value: 24 * 60 * 60 },
] as const;

export const MIN_TTL_SECONDS = 1;
export const MAX_TTL_SECONDS = 24 * 60 * 60;

export enum SecretTypes {
    TEXT = 'text',
    FILE = 'file',
}

// Maximum number of files that can be bundled into a single secret
export const MAX_FILE_COUNT = 20;

export const DEFAULT_MAX_UPLOAD_SIZE_MB = 3;

export function resolveMaxUploadSizeMb(rawValue?: string | number | null): number {
    const parsed = typeof rawValue === 'number'
        ? rawValue
        : typeof rawValue === 'string'
        ? Number.parseFloat(rawValue)
        : Number.NaN;
    if (!Number.isFinite(parsed)) return DEFAULT_MAX_UPLOAD_SIZE_MB;
    return Math.max(1, parsed);
}

export function maxUploadSizeMbToBytes(sizeInMb: number): number {
    return Math.round(Math.max(1, sizeInMb) * 1024 * 1024);
}

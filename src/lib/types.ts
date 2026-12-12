import type { SecretTypes } from './constants.ts';

export interface VaultData {
    iv: string;
    secretType: SecretTypes;
    data: string;
}

export interface VaultRequestPayload extends VaultData {
    ttl: number;
}

export type BurnResponse = VaultData;

export interface RuntimeConfig {
    maxUploadSizeMb: number;
    wechatIntercept: boolean;
}

// 1. Generate random key (AES-256)
export async function generateKey(): Promise<string> {
    const key = await globalThis.crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        true,
        ["encrypt", "decrypt"]
    );
    const exported = await globalThis.crypto.subtle.exportKey("raw", key);
    return arrayBufferToBase64(exported);
}

// 2. Encrypt raw bytes
export async function encryptBytes(bytes: Uint8Array, keyStr: string) {
    const key = await importKey(keyStr);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12)); // GCM standard IV length
    const payload = new Uint8Array(bytes);

    const encryptedContent = await globalThis.crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        payload
    );

    return {
        iv: arrayBufferToBase64(iv.buffer),
        data: arrayBufferToBase64(encryptedContent),
    };
}

// 3. Encrypt UTF-8 text
export async function encryptData(content: string, keyStr: string) {
    const encodedContent = new TextEncoder().encode(content);
    return encryptBytes(encodedContent, keyStr);
}

// 4. Decrypt to raw bytes
export async function decryptToBytes(
    encryptedData: string,
    ivStr: string,
    keyStr: string
): Promise<Uint8Array> {
    try {
        const key = await importKey(keyStr);
        const iv = base64ToArrayBuffer(ivStr);
        const data = base64ToArrayBuffer(encryptedData);

        const decrypted = await globalThis.crypto.subtle.decrypt(
            { name: "AES-GCM", iv },
            key,
            data
        );
        return new Uint8Array(decrypted);
    } catch (e) {
        console.error("Decryption failed", e);
        throw new Error("Decryption failed: invalid key or data corrupted");
    }
}

// 5. Decrypt to UTF-8 text
export async function decryptData(encryptedData: string, ivStr: string, keyStr: string) {
    const decryptedBytes = await decryptToBytes(encryptedData, ivStr, keyStr);
    return new TextDecoder().decode(decryptedBytes);
}

async function importKey(base64Key: string): Promise<CryptoKey> {
    const keyBuffer = base64ToArrayBuffer(base64Key);
    return globalThis.crypto.subtle.importKey(
        "raw",
        keyBuffer,
        "AES-GCM",
        true,
        ["encrypt", "decrypt"]
    );
}

const BASE64_CHUNK_SIZE = 0x8000;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    const chunks: string[] = [];

    for (let i = 0; i < bytes.byteLength; i += BASE64_CHUNK_SIZE) {
        const chunk = bytes.subarray(i, i + BASE64_CHUNK_SIZE);
        chunks.push(String.fromCharCode(...chunk));
    }

    return globalThis.btoa(chunks.join(""))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
    let safeBase64 = base64.replace(/-/g, "+").replace(/_/g, "/");
    while (safeBase64.length % 4) {
        safeBase64 += "=";
    }
    const binaryString = globalThis.atob(safeBase64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
}

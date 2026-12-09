// Binary bundle format v2 ("OLF2"):
// [0..3]  ASCII magic "OLF2"
// [4..7]  uint32 big-endian header byte length
// [8..N]  UTF-8 JSON header: { files: Array<{ name: string; type: string; size: number }> }
// [N.. ]  Raw file bytes concatenated in order
//
// Backwards compatible with legacy v1 JSON payloads:
// { fileName: string; fileType: string; fileData: string (data URL) }

const BUNDLE_MAGIC = [0x4f, 0x4c, 0x46, 0x32] as const; // "OLF2"

interface BundleHeaderFile {
    name: string;
    type: string;
    size: number;
}

interface BundleHeader {
    files: BundleHeaderFile[];
}

interface LegacyFilePayload {
    fileName: string;
    fileType?: string;
    fileData: string;
}

export interface DecryptedFileItem {
    id: string;
    name: string;
    type: string;
    size: number;
    blob: Blob;
    objectUrl: string;
}

export type FileCategory =
    | "image"
    | "video"
    | "audio"
    | "archive"
    | "code"
    | "key"
    | "document";

const PREVIEWABLE_IMAGE_TYPES = new Set([
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp",
    "image/gif",
    "image/avif",
]);

const CODE_EXTENSIONS = new Set([
    "js", "ts", "tsx", "jsx", "mjs", "cjs", "json", "yaml", "yml", "toml",
    "xml", "html", "css", "scss", "sh", "bash", "zsh", "py", "go", "rs",
    "java", "kt", "swift", "c", "cpp", "h", "sql", "env", "ini", "conf",
]);

const KEY_EXTENSIONS = new Set([
    "pem", "key", "pub", "crt", "cer", "p12", "pfx", "asc", "gpg", "pgp", "ppk", "jks",
]);

const KEY_FILENAMES = /^(id_(rsa|ed25519|ecdsa|dsa)|authorized_keys)$/i;

const ARCHIVE_EXTENSIONS = new Set([
    "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar",
]);

export function getFileExtension(fileName: string): string {
    const trimmed = fileName.trim();
    const dotIndex = trimmed.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === trimmed.length - 1) return "";
    return trimmed.slice(dotIndex + 1).toLowerCase();
}

export function isPreviewableImage(mimeType: string): boolean {
    return PREVIEWABLE_IMAGE_TYPES.has(mimeType.toLowerCase());
}

export function getFileCategory(mimeType: string, fileName: string): FileCategory {
    const mime = mimeType.toLowerCase();
    const ext = getFileExtension(fileName);

    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("video/")) return "video";
    if (mime.startsWith("audio/")) return "audio";
    if (
        KEY_EXTENSIONS.has(ext) ||
        KEY_FILENAMES.test(fileName.trim()) ||
        mime.includes("x-x509") ||
        mime.includes("pkcs")
    ) {
        return "key";
    }
    if (
        ARCHIVE_EXTENSIONS.has(ext) ||
        mime.includes("zip") ||
        mime.includes("compressed") ||
        mime.includes("tar") ||
        mime.includes("gzip")
    ) {
        return "archive";
    }
    if (
        CODE_EXTENSIONS.has(ext) ||
        fileName.toLowerCase().startsWith(".env") ||
        mime.includes("json") ||
        mime.includes("javascript") ||
        mime.includes("xml")
    ) {
        return "code";
    }
    return "document";
}

export function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 100 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    const mb = bytes / (1024 * 1024);
    return `${mb >= 10 ? mb.toFixed(1) : mb.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1")} MB`;
}

export function formatSizeLimit(bytes: number): string {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

export async function packFilesToBytes(files: File[]): Promise<Uint8Array<ArrayBuffer>> {
    if (files.length === 0) {
        throw new Error("No files selected.");
    }

    const buffers = await Promise.all(
        files.map(async (file) => {
            try {
                return new Uint8Array(await file.arrayBuffer());
            } catch {
                throw new Error("Couldn't read file. Try selecting it again.");
            }
        })
    );

    const header: BundleHeader = {
        files: files.map((file, index) => ({
            name: file.name || `file-${index + 1}`,
            type: file.type || "",
            size: buffers[index].byteLength,
        })),
    };

    const headerBytes = new TextEncoder().encode(JSON.stringify(header));
    const totalBodyBytes = buffers.reduce((sum, buf) => sum + buf.byteLength, 0);
    const totalBytes = 8 + headerBytes.byteLength + totalBodyBytes;

    const output = new Uint8Array(new ArrayBuffer(totalBytes));
    output.set(BUNDLE_MAGIC, 0);
    new DataView(output.buffer).setUint32(4, headerBytes.byteLength, false);
    output.set(headerBytes, 8);

    let offset = 8 + headerBytes.byteLength;
    for (const buf of buffers) {
        output.set(buf, offset);
        offset += buf.byteLength;
    }

    return output;
}

function hasBundleMagic(bytes: Uint8Array): boolean {
    if (bytes.byteLength < 8) return false;
    return (
        bytes[0] === BUNDLE_MAGIC[0] &&
        bytes[1] === BUNDLE_MAGIC[1] &&
        bytes[2] === BUNDLE_MAGIC[2] &&
        bytes[3] === BUNDLE_MAGIC[3]
    );
}

function dataUrlToBlob(dataUrl: string, fallbackType: string): Blob {
    const commaIndex = dataUrl.indexOf(",");
    if (commaIndex === -1) {
        throw new Error("Corrupted file payload.");
    }

    const meta = dataUrl.slice(0, commaIndex);
    const data = dataUrl.slice(commaIndex + 1);
    const mimeMatch = /^data:([^;,]+)/i.exec(meta);
    const mimeType = fallbackType || mimeMatch?.[1] || "application/octet-stream";

    if (meta.includes(";base64")) {
        const binaryString = globalThis.atob(data);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
            bytes[i] = binaryString.charCodeAt(i);
        }
        return new Blob([bytes], { type: mimeType });
    }

    return new Blob([decodeURIComponent(data)], { type: mimeType });
}

export function unpackFilesFromBytes(bytes: Uint8Array): DecryptedFileItem[] {
    if (hasBundleMagic(bytes)) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const headerLength = view.getUint32(4, false);
        const bodyStart = 8 + headerLength;

        if (bodyStart > bytes.byteLength) {
            throw new Error("Decrypted file bundle is truncated.");
        }

        const headerJson = new TextDecoder().decode(bytes.subarray(8, bodyStart));
        const header = JSON.parse(headerJson) as BundleHeader;

        if (!header || !Array.isArray(header.files) || header.files.length === 0) {
            throw new Error("Decrypted file bundle is empty.");
        }

        let offset = bodyStart;
        return header.files.map((meta, index) => {
            const size = Number(meta.size);
            if (!Number.isFinite(size) || size < 0 || offset + size > bytes.byteLength) {
                throw new Error("Decrypted file bundle is corrupted.");
            }
            const fileBytes = bytes.slice(offset, offset + size);
            offset += size;

            const mimeType = meta.type || "";
            const blob = new Blob([fileBytes], { type: mimeType || "application/octet-stream" });
            return {
                id: `${index}-${meta.name}`,
                name: meta.name || `file-${index + 1}`,
                type: mimeType,
                size: blob.size,
                blob,
                objectUrl: URL.createObjectURL(blob),
            };
        });
    }

    // Legacy v1 single-file JSON payload
    const text = new TextDecoder().decode(bytes);
    const legacy = JSON.parse(text) as LegacyFilePayload;
    if (!legacy || typeof legacy.fileName !== "string" || typeof legacy.fileData !== "string") {
        throw new Error("Decrypted file data is invalid.");
    }

    const mimeType = legacy.fileType || "";
    const blob = dataUrlToBlob(legacy.fileData, mimeType);
    return [
        {
            id: `0-${legacy.fileName}`,
            name: legacy.fileName,
            type: mimeType,
            size: blob.size,
            blob,
            objectUrl: URL.createObjectURL(blob),
        },
    ];
}

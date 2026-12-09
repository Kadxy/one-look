// Zero-dependency uncompressed (STORE) PKZIP archive generator with UTF-8 filenames.

const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date: Date): { dosTime: number; dosDate: number } {
    const year = Math.max(1980, date.getFullYear());
    const dosTime =
        ((date.getHours() & 0x1f) << 11) |
        ((date.getMinutes() & 0x3f) << 5) |
        ((date.getSeconds() >> 1) & 0x1f);
    const dosDate =
        (((year - 1980) & 0x7f) << 9) |
        (((date.getMonth() + 1) & 0x0f) << 5) |
        (date.getDate() & 0x1f);
    return { dosTime, dosDate };
}

function sanitizeZipEntryName(rawName: string, usedNames: Set<string>): string {
    // Strip path separators / traversal to keep extracted files flat and safe
    const baseName = rawName
        .replace(/\\/g, "/")
        .split("/")
        .filter((part) => part && part !== "." && part !== "..")
        .pop() || "file";

    if (!usedNames.has(baseName.toLowerCase())) {
        usedNames.add(baseName.toLowerCase());
        return baseName;
    }

    const dotIndex = baseName.lastIndexOf(".");
    const hasExtension = dotIndex > 0 && dotIndex < baseName.length - 1;
    const stem = hasExtension ? baseName.slice(0, dotIndex) : baseName;
    const ext = hasExtension ? baseName.slice(dotIndex) : "";

    let counter = 1;
    while (true) {
        const candidate = `${stem} (${counter})${ext}`;
        if (!usedNames.has(candidate.toLowerCase())) {
            usedNames.add(candidate.toLowerCase());
            return candidate;
        }
        counter++;
    }
}

export interface ZipInputEntry {
    name: string;
    bytes: Uint8Array;
}

export function buildZipBytes(entries: ZipInputEntry[]): Uint8Array<ArrayBuffer> {
    const encoder = new TextEncoder();
    const usedNames = new Set<string>();
    const { dosTime, dosDate } = getDosDateTime(new Date());

    const prepared = entries.map((entry) => {
        const safeName = sanitizeZipEntryName(entry.name, usedNames);
        const nameBytes = encoder.encode(safeName);
        return {
            nameBytes,
            data: entry.bytes,
            crc: crc32(entry.bytes),
        };
    });

    let localSectionSize = 0;
    let centralSectionSize = 0;
    for (const item of prepared) {
        localSectionSize += 30 + item.nameBytes.length + item.data.length;
        centralSectionSize += 46 + item.nameBytes.length;
    }

    const totalSize = localSectionSize + centralSectionSize + 22;
    const output = new Uint8Array(new ArrayBuffer(totalSize));
    const view = new DataView(output.buffer);

    const localOffsets: number[] = [];
    let offset = 0;

    // 1. Local file headers + raw file data
    for (const item of prepared) {
        localOffsets.push(offset);

        view.setUint32(offset, 0x04034b50, true); // Local file header signature
        view.setUint16(offset + 4, 20, true); // Version needed to extract (2.0)
        view.setUint16(offset + 6, 0x0800, true); // General purpose bit flag (UTF-8)
        view.setUint16(offset + 8, 0, true); // Compression method: 0 (STORE)
        view.setUint16(offset + 10, dosTime, true);
        view.setUint16(offset + 12, dosDate, true);
        view.setUint32(offset + 14, item.crc, true);
        view.setUint32(offset + 18, item.data.length, true); // Compressed size
        view.setUint32(offset + 22, item.data.length, true); // Uncompressed size
        view.setUint16(offset + 26, item.nameBytes.length, true);
        view.setUint16(offset + 28, 0, true); // Extra field length

        output.set(item.nameBytes, offset + 30);
        output.set(item.data, offset + 30 + item.nameBytes.length);
        offset += 30 + item.nameBytes.length + item.data.length;
    }

    const centralDirOffset = offset;

    // 2. Central directory file headers
    for (let i = 0; i < prepared.length; i++) {
        const item = prepared[i];

        view.setUint32(offset, 0x02014b50, true); // Central directory signature
        view.setUint16(offset + 4, 20, true); // Version made by
        view.setUint16(offset + 6, 20, true); // Version needed
        view.setUint16(offset + 8, 0x0800, true); // General purpose bit flag (UTF-8)
        view.setUint16(offset + 10, 0, true); // Compression method: STORE
        view.setUint16(offset + 12, dosTime, true);
        view.setUint16(offset + 14, dosDate, true);
        view.setUint32(offset + 16, item.crc, true);
        view.setUint32(offset + 20, item.data.length, true);
        view.setUint32(offset + 24, item.data.length, true);
        view.setUint16(offset + 28, item.nameBytes.length, true);
        view.setUint16(offset + 30, 0, true); // Extra length
        view.setUint16(offset + 32, 0, true); // Comment length
        view.setUint16(offset + 34, 0, true); // Disk number start
        view.setUint16(offset + 36, 0, true); // Internal attributes
        view.setUint32(offset + 38, 0, true); // External attributes
        view.setUint32(offset + 42, localOffsets[i], true); // Relative offset of local header

        output.set(item.nameBytes, offset + 46);
        offset += 46 + item.nameBytes.length;
    }

    // 3. End of central directory record (EOCD)
    view.setUint32(offset, 0x06054b50, true);
    view.setUint16(offset + 4, 0, true); // Disk number
    view.setUint16(offset + 6, 0, true); // Central directory start disk
    view.setUint16(offset + 8, prepared.length, true);
    view.setUint16(offset + 10, prepared.length, true);
    view.setUint32(offset + 12, centralSectionSize, true);
    view.setUint32(offset + 16, centralDirOffset, true);
    view.setUint16(offset + 20, 0, true); // Comment length

    return output;
}

export async function createZipFromBlobs(
    files: Array<{ name: string; blob: Blob }>
): Promise<Blob> {
    const entries: ZipInputEntry[] = await Promise.all(
        files.map(async (file) => ({
            name: file.name,
            bytes: new Uint8Array(await file.blob.arrayBuffer()),
        }))
    );
    return new Blob([buildZipBytes(entries)], { type: "application/zip" });
}

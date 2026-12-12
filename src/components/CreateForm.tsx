import { useEffect, useState, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { generateKey, encryptData, encryptBytes } from "@/lib/crypto";
import {
    AlertCircle,
    ArrowRight,
    Check,
    Clock,
    CloudUpload,
    Copy,
    Info,
    Key,
    Link2,
    Lock,
    Minus,
    Paperclip,
    Plus,
    ShieldCheck,
    X,
} from "lucide-react";
import { cn, copyToClipboard as copyText, getShareLink } from "@/lib/utils";
import {
    TTL_OPTIONS,
    SecretTypes,
    MAX_FILE_COUNT,
} from "@/lib/constants";
import { getMaxFileSizeBytes } from "@/lib/runtime-config";
import {
    formatFileSize,
    formatSizeLimit,
    isPreviewableImage,
    packFilesToBytes,
} from "@/lib/files";
import { FileThumbnail } from "@/components/FileThumbnail";
import type { VaultRequestPayload } from "@/lib/types";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

// Minimum display times per real pipeline stage:
// Each stage awaits its actual work (key gen -> local encryption -> network upload -> done).
// Fast stages stay smooth; slow stages honestly hold on the active step until finished.
const LOADING_STEPS = [
    { icon: Key, text: "Forging keys...", duration: 200 },
    { icon: Lock, text: "Encrypting locally...", duration: 240 },
    { icon: CloudUpload, text: "Storing ciphertext...", duration: 180 },
    { icon: ShieldCheck, text: "Ready.", duration: 160 },
];

const MAX_FILE_SIZE = getMaxFileSizeBytes();

const CIPHER_PHASES = ["KEY MATERIAL", "LOCAL CIPHER", "UPLOAD BUFFER", "SEALED"];
const CIPHER_ROW_COUNT = 3;
const CIPHER_BYTES_PER_ROW = 10;
const QUOTA_WARNING_THRESHOLD = 0.75;
const TTL_SHORT_LABELS: Record<number, string> = {
    [10 * 60]: "10m",
    [30 * 60]: "30m",
    [60 * 60]: "1h",
    [12 * 60 * 60]: "12h",
    [24 * 60 * 60]: "24h",
};

interface StagedFile {
    id: string;
    file: File;
    previewUrl: string | null;
}

interface ToastState {
    id: number;
    message: string;
    tone: "info" | "error";
}

const TOAST_DURATION_MS = 3200;

function createCipherRows(): string[][] {
    const bytes = new Uint8Array(CIPHER_ROW_COUNT * CIPHER_BYTES_PER_ROW);
    window.crypto.getRandomValues(bytes);

    return Array.from({ length: CIPHER_ROW_COUNT }, (_, rowIndex) => {
        const start = rowIndex * CIPHER_BYTES_PER_ROW;
        return Array.from(bytes.slice(start, start + CIPHER_BYTES_PER_ROW), (byte) =>
            byte.toString(16).padStart(2, "0").toUpperCase()
        );
    });
}

function getFileSignature(file: File): string {
    return `${file.name}:${file.size}:${file.lastModified}`;
}

function CipherStream({ phase }: { phase: number }) {
    const [rows] = useState(createCipherRows);

    return (
        <div
            className="control-surface relative h-40 w-full overflow-hidden rounded-xl select-none sm:h-48"
            aria-hidden="true"
        >
            <div className="absolute inset-x-4 top-3 z-10 flex items-center justify-between font-mono text-[10px] tracking-[0.16em] text-[var(--app-muted)]">
                <span>{CIPHER_PHASES[phase]}</span>
                <span>AES-256-GCM</span>
            </div>

            <div className="absolute inset-x-0 top-9 bottom-3 overflow-hidden [mask-image:linear-gradient(90deg,transparent,black_8%,black_92%,transparent)]">
                <div className="flex h-full flex-col justify-center gap-2">
                    {rows.map((row, rowIndex) => (
                        <motion.div
                            key={rowIndex}
                            className="flex w-full justify-between px-4 font-mono text-[10px]"
                            animate={{ opacity: [0.48, 0.72, 0.48] }}
                            transition={{
                                duration: 1.1,
                                delay: rowIndex * 0.12,
                                repeat: Infinity,
                                ease: "easeInOut",
                            }}
                        >
                            {row.map((byte, byteIndex) => (
                                <span
                                    key={`${rowIndex}-${byteIndex}`}
                                    className="flex h-5 w-6 items-center justify-center rounded border border-[var(--app-border)] bg-[var(--app-hover)] text-[var(--app-muted)] sm:w-7"
                                >
                                    {byte}
                                </span>
                            ))}
                        </motion.div>
                    ))}
                </div>
            </div>

            <motion.div
                className="cipher-scan-line absolute inset-x-4 top-9 h-px"
                animate={{ y: [0, 88, 0], opacity: [0, 0.65, 0] }}
                transition={{ duration: 1.1, repeat: Infinity, ease: "linear" }}
            />
        </div>
    );
}

export default function CreateForm({ setInresult }: { setInresult: (inResult: boolean) => void }) {
    const shouldReduceMotion = useReducedMotion();
    const [content, setContent] = useState("");
    const [stagedFiles, setStagedFiles] = useState<StagedFile[]>([]);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const dragDepthRef = useRef(0);
    const previewUrlsRef = useRef<Set<string>>(new Set());
    const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const nextFileIdRef = useRef(0);
    const nextToastIdRef = useRef(0);

    const [ttl, setTtl] = useState(TTL_OPTIONS.at(-1)?.value || 24 * 60 * 60);
    const [linkNum, setLinkNum] = useState(1);

    const [isLoading, setIsLoading] = useState(false);
    const [loadingStep, setLoadingStep] = useState(0);

    const [isShaking, setIsShaking] = useState(false);
    const [toast, setToast] = useState<ToastState | null>(null);
    const [isDragging, setIsDragging] = useState(false);

    const [resultLinks, setResultLinks] = useState<string[]>([]);
    const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

    const isFileMode = stagedFiles.length > 0;
    const totalFileSize = stagedFiles.reduce((sum, item) => sum + item.file.size, 0);
    const remainingBytes = Math.max(0, MAX_FILE_SIZE - totalFileSize);
    const isNearLimit = totalFileSize / MAX_FILE_SIZE >= QUOTA_WARNING_THRESHOLD;
    const canAddMoreFiles =
        !isLoading && remainingBytes > 0 && stagedFiles.length < MAX_FILE_COUNT;

    useEffect(() => {
        setInresult(resultLinks.length > 0);
    }, [resultLinks, setInresult]);

    useEffect(() => {
        const previewUrls = previewUrlsRef.current;
        return () => {
            if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
            if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
            for (const url of previewUrls) {
                URL.revokeObjectURL(url);
            }
            previewUrls.clear();
        };
    }, []);

    const dismissToast = useCallback(() => {
        if (toastTimerRef.current) {
            clearTimeout(toastTimerRef.current);
            toastTimerRef.current = null;
        }
        setToast(null);
    }, []);

    const showToast = useCallback((message: string, tone: "info" | "error" = "info") => {
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        setToast({ id: ++nextToastIdRef.current, message, tone });
        toastTimerRef.current = setTimeout(() => {
            toastTimerRef.current = null;
            setToast(null);
        }, TOAST_DURATION_MS);
    }, []);

    const triggerShake = useCallback(() => {
        setIsShaking(true);
        if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
        shakeTimerRef.current = setTimeout(() => setIsShaking(false), 450);
    }, []);

    const revokePreviewUrl = useCallback((url: string | null) => {
        if (!url) return;
        URL.revokeObjectURL(url);
        previewUrlsRef.current.delete(url);
    }, []);

    const clearFiles = useCallback(() => {
        setStagedFiles((prev) => {
            for (const item of prev) {
                revokePreviewUrl(item.previewUrl);
            }
            return [];
        });
        if (fileInputRef.current) fileInputRef.current.value = "";
    }, [revokePreviewUrl]);

    const removeFile = useCallback(
        (id: string) => {
            setStagedFiles((prev) => {
                const target = prev.find((item) => item.id === id);
                if (target) revokePreviewUrl(target.previewUrl);
                return prev.filter((item) => item.id !== id);
            });
        },
        [revokePreviewUrl]
    );

    const addFiles = useCallback(
        (incoming: File[], directoryCount = 0) => {
            if (isLoading) return;

            if (stagedFiles.length === 0 && content.trim().length > 0) {
                showToast("Clear text to attach files", "info");
                triggerShake();
                return;
            }

            if (incoming.length === 0) {
                if (directoryCount > 0) {
                    showToast("Folders aren't supported", "error");
                    triggerShake();
                }
                return;
            }

            const existingSignatures = new Set(
                stagedFiles.map((item) => getFileSignature(item.file))
            );

            let runningSize = totalFileSize;
            let runningCount = stagedFiles.length;

            const accepted: StagedFile[] = [];
            let oversizeCount = 0;
            let duplicateCount = 0;
            let overCountLimit = 0;

            for (const file of incoming) {
                const sig = getFileSignature(file);
                if (existingSignatures.has(sig)) {
                    duplicateCount++;
                    continue;
                }

                if (runningCount >= MAX_FILE_COUNT) {
                    overCountLimit++;
                    continue;
                }

                if (runningSize + file.size > MAX_FILE_SIZE) {
                    oversizeCount++;
                    continue;
                }

                existingSignatures.add(sig);
                runningSize += file.size;
                runningCount++;

                const previewUrl = isPreviewableImage(file.type)
                    ? URL.createObjectURL(file)
                    : null;
                if (previewUrl) previewUrlsRef.current.add(previewUrl);

                accepted.push({
                    id: `file-${++nextFileIdRef.current}`,
                    file,
                    previewUrl,
                });
            }

            if (accepted.length > 0) {
                if (content.length > 0) setContent("");
                setStagedFiles((prev) => [...prev, ...accepted]);
            }

            const limitLabel = formatSizeLimit(MAX_FILE_SIZE);
            if (oversizeCount > 0) {
                if (accepted.length > 0) {
                    showToast(
                        `${oversizeCount} ${oversizeCount === 1 ? "file" : "files"} skipped (${limitLabel} limit)`,
                        "error"
                    );
                } else if (stagedFiles.length > 0) {
                    showToast(
                        remainingBytes === 0
                            ? `${limitLabel} limit reached`
                            : `Not enough space (${formatFileSize(remainingBytes)} left)`,
                        "error"
                    );
                    triggerShake();
                } else {
                    showToast(`Exceeds ${limitLabel} limit`, "error");
                    triggerShake();
                }
            } else if (overCountLimit > 0) {
                showToast(`Up to ${MAX_FILE_COUNT} files per secret`, "error");
                if (accepted.length === 0) triggerShake();
            } else if (directoryCount > 0) {
                showToast(
                    accepted.length > 0 ? "Folders were skipped" : "Folders aren't supported",
                    accepted.length > 0 ? "info" : "error"
                );
                if (accepted.length === 0) triggerShake();
            } else if (duplicateCount > 0 && accepted.length === 0) {
                showToast("Already added", "info");
            }
        },
        [content, isLoading, remainingBytes, showToast, stagedFiles, totalFileSize, triggerShake]
    );

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files ? Array.from(e.target.files) : [];
        e.target.value = "";
        if (files.length > 0) {
            addFiles(files);
        }
    };

    const handleTextareaPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        if (content.trim().length > 0) return;
        const pastedFiles = Array.from(e.clipboardData.files);
        if (pastedFiles.length > 0) {
            e.preventDefault();
            addFiles(pastedFiles);
        }
    };

    const handleDragEnter = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!e.dataTransfer.types.includes("Files")) return;
        dragDepthRef.current += 1;
        setIsDragging(true);
    }, []);

    const handleDragOver = useCallback(
        (e: React.DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer.types.includes("Files")) {
                e.dataTransfer.dropEffect =
                    stagedFiles.length === 0 && content.trim().length > 0 ? "none" : "copy";
            }
        },
        [content, stagedFiles.length]
    );

    const handleDragLeave = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
            setIsDragging(false);
        }
    }, []);

    const handleDrop = useCallback(
        (e: React.DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            dragDepthRef.current = 0;
            setIsDragging(false);

            const items = e.dataTransfer.items ? Array.from(e.dataTransfer.items) : [];
            let directoryCount = 0;
            const droppedFiles: File[] = [];

            if (items.length > 0) {
                for (const item of items) {
                    if (item.kind !== "file") continue;
                    const entry =
                        typeof item.webkitGetAsEntry === "function"
                            ? item.webkitGetAsEntry()
                            : null;
                    if (entry?.isDirectory) {
                        directoryCount++;
                        continue;
                    }
                    const file = item.getAsFile();
                    if (file) droppedFiles.push(file);
                }
            } else {
                droppedFiles.push(...Array.from(e.dataTransfer.files));
            }

            addFiles(droppedFiles, directoryCount);
        },
        [addFiles]
    );

    const handleCreate = async () => {
        const hasText = content.trim().length > 0;
        const hasFiles = stagedFiles.length > 0;

        if (!hasText && !hasFiles) {
            triggerShake();
            return;
        }

        const activeSecretType = hasFiles ? SecretTypes.FILE : SecretTypes.TEXT;
        const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        const minDuration = (stepIndex: number) =>
            shouldReduceMotion ? 0 : LOADING_STEPS[stepIndex].duration;

        dismissToast();
        setResultLinks([]);
        setIsLoading(true);
        setLoadingStep(0);

        try {
            // Step 0: Forging keys (real key generation)
            const keyStepStart = Date.now();
            const keys = await Promise.all(
                Array.from({ length: linkNum }, () => generateKey())
            );
            await sleep(Math.max(0, minDuration(0) - (Date.now() - keyStepStart)));

            // Step 1: Encrypting locally (real file packing + AES-256-GCM encryption)
            setLoadingStep(1);
            const encryptStepStart = Date.now();
            const packedBytes = hasFiles
                ? await packFilesToBytes(stagedFiles.map((item) => item.file))
                : null;
            const encryptedData = await Promise.all(
                keys.map(async (key) => {
                    const encrypted = packedBytes
                        ? await encryptBytes(packedBytes, key)
                        : await encryptData(content, key);
                    return { encrypted, key };
                })
            );
            await sleep(Math.max(0, minDuration(1) - (Date.now() - encryptStepStart)));

            // Step 2: Storing ciphertext (real network upload — holds here until every upload completes)
            setLoadingStep(2);
            const uploadStepStart = Date.now();
            const results = await Promise.all(
                encryptedData.map(async ({ encrypted, key }) => {
                    const { iv, data } = encrypted;
                    const res = await fetch("/api/vault", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            iv,
                            secretType: activeSecretType,
                            data,
                            ttl,
                        } as VaultRequestPayload),
                    });
                    if (!res.ok) {
                        if (res.status === 413) {
                            throw new Error(`Exceeds ${formatSizeLimit(MAX_FILE_SIZE)} limit`);
                        }
                        const errorBody = await res.json().catch(() => ({}));
                        throw new Error(errorBody.error || "Couldn't save secret. Try again.");
                    }
                    const { id } = await res.json();
                    return getShareLink(id, key);
                })
            );
            await sleep(Math.max(0, minDuration(2) - (Date.now() - uploadStepStart)));

            // Step 3: Ready (confirmed stored)
            setLoadingStep(3);
            await sleep(minDuration(3));

            setIsLoading(false);
            setLoadingStep(0);
            setResultLinks(results);
            clearFiles();
            setContent("");
        } catch (err) {
            console.error(err);
            showToast(
                err instanceof Error ? err.message : "Couldn't save secret. Try again.",
                "error"
            );
            triggerShake();
            setIsLoading(false);
            setLoadingStep(0);
        }
    };

    const copyToClipboard = (link: string, index: number) => {
        copyText(link);
        setCopiedIndex(index);
        setTimeout(() => setCopiedIndex(null), 2000);
    };

    const copyAll = () => {
        const text = resultLinks.join("\n");
        copyText(text);
        setCopiedIndex(999);
        setTimeout(() => setCopiedIndex(null), 2000);
    };

    const resetToCreateNew = () => {
        setResultLinks([]);
        setCopiedIndex(null);
        setIsLoading(false);
        setLoadingStep(0);
        dismissToast();
    };

    const dropBlockedByText = !isFileMode && content.trim().length > 0;

    return (
        <div className="w-full max-w-xl space-y-3">
            <input
                type="file"
                multiple
                ref={fileInputRef}
                className="hidden"
                onChange={handleFileSelect}
            />

            {resultLinks.length > 0 ? (
                <>
                    <motion.div
                        initial={{ scale: 0.92, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{
                            type: "spring",
                            stiffness: 420,
                            damping: 32,
                        }}
                        className="app-surface overflow-hidden rounded-2xl"
                    >
                        <div className="flex items-center justify-between gap-3 border-b border-[var(--app-border)] px-4 py-4 select-none sm:px-6">
                            <div className="flex items-center gap-2 text-xs font-medium tracking-wide text-[var(--app-text-soft)]">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                <span>Secured</span>
                            </div>
                            <div className="text-right font-mono text-xs text-[var(--app-muted)]">
                                Auto-burns in {TTL_OPTIONS.find((t) => t.value === ttl)?.label}
                            </div>
                        </div>

                        <div className="max-h-[60vh] space-y-2 overflow-y-auto p-4">
                            {resultLinks.map((link, idx) => (
                                <div key={idx} className="group relative">
                                    <div className="control-surface flex min-h-14 items-center gap-2 rounded-xl px-2.5 py-1.5 transition-colors sm:gap-3 sm:px-3">
                                        <div className="min-w-0 flex-1">
                                            <input
                                                readOnly
                                                value={link}
                                                onClick={(e) => e.currentTarget.select()}
                                                aria-label={`Secured link ${idx + 1}`}
                                                className="no-scrollbar h-11 w-full cursor-pointer bg-transparent font-mono text-xs text-[var(--app-text-soft)] outline-none focus:text-[var(--app-text)]"
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => copyToClipboard(link, idx)}
                                            aria-label={
                                                copiedIndex === idx
                                                    ? `Link ${idx + 1} copied`
                                                    : `Copy link ${idx + 1}`
                                            }
                                            className={cn(
                                                "focus-ring flex h-11 w-11 flex-shrink-0 cursor-pointer items-center justify-center rounded-lg transition-all",
                                                copiedIndex === idx
                                                    ? "bg-[var(--app-hover-strong)] text-[var(--app-text)]"
                                                    : "text-[var(--app-muted)] hover:bg-[var(--app-hover)] hover:text-[var(--app-text)]"
                                            )}
                                        >
                                            {copiedIndex === idx ? (
                                                <Check className="h-3.5 w-3.5" />
                                            ) : (
                                                <Copy className="h-3.5 w-3.5" />
                                            )}
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>

                        {resultLinks.length > 1 && (
                            <div className="px-4 pt-3 pb-4">
                                <button
                                    type="button"
                                    onClick={copyAll}
                                    className={cn(
                                        "control-surface focus-ring flex min-h-11 w-full cursor-pointer items-center justify-center rounded-xl px-4 text-sm font-medium transition-colors select-none",
                                        copiedIndex === 999
                                            ? "text-[var(--app-text)]"
                                            : "text-[var(--app-text-soft)] hover:text-[var(--app-text)]"
                                    )}
                                >
                                    <span className="inline-flex w-[5.5rem] items-center justify-center gap-2">
                                        {copiedIndex === 999 ? (
                                            <>
                                                <Check className="h-4 w-4" />
                                                <span>Copied</span>
                                            </>
                                        ) : (
                                            <>
                                                <Copy className="h-4 w-4" />
                                                <span>Copy All</span>
                                            </>
                                        )}
                                    </span>
                                </button>
                            </div>
                        )}
                    </motion.div>

                    <button
                        type="button"
                        onClick={resetToCreateNew}
                        className="focus-ring flex min-h-11 w-full cursor-pointer items-center justify-center rounded-lg text-center text-sm text-[var(--app-muted)] underline decoration-[var(--app-border-strong)] underline-offset-4 transition-colors hover:text-[var(--app-text-soft)] hover:decoration-[var(--app-muted)] select-none"
                    >
                        Create another
                    </button>
                </>
            ) : (
                <div className="space-y-5 sm:space-y-6">
                    <div>
                        <div
                            className="relative origin-center"
                            onDragEnter={handleDragEnter}
                            onDragOver={handleDragOver}
                            onDragLeave={handleDragLeave}
                            onDrop={handleDrop}
                        >
                            {isFileMode ? (
                                <div
                                    className={cn(
                                        "control-surface relative flex max-h-[14.125rem] w-full flex-col overflow-hidden rounded-xl transition-colors sm:max-h-[17.75rem]",
                                        isDragging &&
                                            "border-dashed border-[var(--app-border-strong)] bg-[var(--app-hover)]",
                                        isShaking &&
                                            "animate-shake border-[var(--app-border-strong)]"
                                    )}
                                    aria-busy={isLoading}
                                >
                                    {/* Inset grouped file list — stays mounted while sealing so height never jumps */}
                                    <div
                                        className={cn(
                                            "file-list-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain transition-opacity duration-150",
                                            isLoading && "opacity-55"
                                        )}
                                    >
                                        <ul
                                            aria-label="Attached files"
                                            className="divide-y divide-[var(--app-border)]"
                                        >
                                            {stagedFiles.map((item) => (
                                                <li
                                                    key={item.id}
                                                    className="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-[var(--app-hover)] sm:px-4"
                                                >
                                                    <FileThumbnail
                                                        name={item.file.name}
                                                        mimeType={item.file.type}
                                                        previewUrl={item.previewUrl}
                                                        size="sm"
                                                    />
                                                    <div className="min-w-0 flex-1 text-left">
                                                        <p
                                                            className="truncate text-[13.5px] font-medium leading-5 text-[var(--app-text)]"
                                                            title={item.file.name}
                                                        >
                                                            {item.file.name}
                                                        </p>
                                                        <p className="mt-0.5 text-xs leading-4 text-[var(--app-muted)] tabular-nums">
                                                            {formatFileSize(item.file.size)}
                                                        </p>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => removeFile(item.id)}
                                                        disabled={isLoading}
                                                        className="focus-ring flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--app-muted)] transition-colors hover:bg-[var(--app-hover-strong)] hover:text-[var(--app-text)] disabled:pointer-events-none disabled:opacity-40"
                                                        aria-label={`Remove ${item.file.name}`}
                                                        title="Remove file"
                                                    >
                                                        <X className="h-4 w-4" />
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    </div>

                                    {/* Clean hairline divider & borderless HIG action footer */}
                                    <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--app-border)] px-3.5 py-2 select-none sm:px-4">
                                        <div className="flex min-w-0 items-baseline gap-2 text-xs">
                                            <span className="shrink-0 font-medium text-[var(--app-text-soft)] tabular-nums">
                                                {stagedFiles.length === 1
                                                    ? "1 file"
                                                    : `${stagedFiles.length} files`}
                                            </span>
                                            {(stagedFiles.length > 1 || isNearLimit) && (
                                                <span
                                                    className={cn(
                                                        "truncate tabular-nums",
                                                        remainingBytes === 0
                                                            ? "text-[var(--app-danger)]"
                                                            : isNearLimit
                                                              ? "text-[var(--app-text-soft)]"
                                                              : "text-[var(--app-muted)]"
                                                    )}
                                                >
                                                    {isNearLimit
                                                        ? `${formatFileSize(totalFileSize)} / ${formatSizeLimit(MAX_FILE_SIZE)}`
                                                        : formatFileSize(totalFileSize)}
                                                </span>
                                            )}
                                        </div>

                                        <div className="flex shrink-0 items-center gap-1">
                                            {stagedFiles.length > 1 && (
                                                <button
                                                    type="button"
                                                    onClick={clearFiles}
                                                    disabled={isLoading}
                                                    className="focus-ring flex h-8 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium text-[var(--app-muted)] transition-colors hover:bg-[var(--app-danger-bg)] hover:text-[var(--app-danger)] disabled:pointer-events-none disabled:opacity-40"
                                                >
                                                    Clear
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => fileInputRef.current?.click()}
                                                disabled={!canAddMoreFiles}
                                                className="focus-ring flex h-8 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium text-[var(--app-text)] transition-colors hover:bg-[var(--app-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                                            >
                                                Add more
                                            </button>
                                        </div>
                                    </div>

                                    {isDragging && !isLoading && (
                                        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-[var(--app-surface)]/90 backdrop-blur-[2px]">
                                            <p className="text-sm font-medium text-[var(--app-text)]">
                                                Drop to add files
                                            </p>
                                        </div>
                                    )}
                                </div>
                            ) : isLoading && !shouldReduceMotion ? (
                                <CipherStream phase={loadingStep} />
                            ) : (
                                <div className="relative h-40 sm:h-48">
                                    <textarea
                                        value={content}
                                        onChange={(e) => setContent(e.target.value)}
                                        onPaste={handleTextareaPaste}
                                        placeholder="What's the secret?"
                                        disabled={isLoading}
                                        className={cn(
                                            "control-surface field-control no-scrollbar relative block h-full w-full resize-none rounded-xl px-4 pt-4 pb-11 font-mono text-[15px] leading-7 text-[var(--app-text)] outline-none placeholder:text-[var(--app-muted)] sm:px-5 sm:pt-5",
                                            isDragging &&
                                                !dropBlockedByText &&
                                                "border-dashed border-[var(--app-border-strong)] bg-[var(--app-hover)]",
                                            isShaking &&
                                                "animate-shake border-[var(--app-border-strong)]"
                                        )}
                                        spellCheck={false}
                                    />

                                    {isDragging && (
                                        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-[var(--app-surface)]/90 backdrop-blur-[2px]">
                                            <p className="text-sm font-medium text-[var(--app-text)]">
                                                {dropBlockedByText
                                                    ? "Clear text to attach files"
                                                    : "Drop files to attach"}
                                            </p>
                                        </div>
                                    )}

                                    {!content && !isDragging && !isLoading && (
                                        <button
                                            type="button"
                                            onClick={() => fileInputRef.current?.click()}
                                            className="focus-ring absolute right-3 bottom-3 flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-[var(--app-muted)] transition-colors hover:bg-[var(--app-surface-strong)] hover:text-[var(--app-text)]"
                                            title={`Attach files (Max ${formatSizeLimit(MAX_FILE_SIZE)} total)`}
                                            aria-label={`Attach files, maximum ${formatSizeLimit(MAX_FILE_SIZE)} total`}
                                        >
                                            <Paperclip className="h-4 w-4" />
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Controls */}
                    <div className="grid grid-cols-[minmax(0,1fr)_7.5rem] items-start gap-2 select-none sm:grid-cols-[minmax(0,1fr)_8rem] sm:gap-3">
                        <fieldset className="min-w-0 space-y-2">
                            <legend className="sr-only">Expiration time</legend>
                            <div className="flex h-4 items-center gap-1.5 text-[11px] font-medium whitespace-nowrap sm:text-xs">
                                <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--app-muted)]" />
                                <span className="text-[var(--app-muted)]">Expires after</span>
                            </div>
                            <div
                                className="control-surface grid h-10 min-w-0 grid-cols-5 rounded-lg p-0.5"
                                role="group"
                                aria-label="Secret expiration time"
                            >
                                {TTL_OPTIONS.map((option) => (
                                    <button
                                        key={option.value}
                                        type="button"
                                        onClick={() => setTtl(option.value)}
                                        aria-pressed={ttl === option.value}
                                        aria-label={`Expire after ${option.label}`}
                                        className={cn(
                                            "focus-ring flex h-full min-w-0 cursor-pointer items-center justify-center rounded-md text-[11px] font-medium transition-colors sm:text-xs",
                                            ttl === option.value
                                                ? "bg-[var(--app-surface-strong)] text-[var(--app-text)]"
                                                : "text-[var(--app-muted)] hover:bg-[var(--app-surface-strong)] hover:text-[var(--app-text)]",
                                            isLoading && "cursor-not-allowed opacity-50"
                                        )}
                                        disabled={isLoading}
                                    >
                                        {TTL_SHORT_LABELS[option.value]}
                                    </button>
                                ))}
                            </div>
                        </fieldset>

                        <fieldset className="min-w-0 space-y-2">
                            <legend className="sr-only">Number of one-time links</legend>
                            <div className="flex h-4 items-center gap-1.5 text-[11px] font-medium whitespace-nowrap sm:text-xs">
                                <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--app-muted)]" />
                                <span className="text-[var(--app-muted)]">Copies</span>
                            </div>

                            <div
                                className="control-surface grid h-10 w-full grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] overflow-hidden rounded-lg"
                                role="group"
                                aria-label="Number of one-time links"
                            >
                                <button
                                    type="button"
                                    onClick={() => setLinkNum((current) => Math.max(1, current - 1))}
                                    disabled={isLoading || linkNum === 1}
                                    className="focus-ring flex h-full w-full cursor-pointer items-center justify-center rounded-md text-[var(--app-muted)] transition-colors hover:bg-[var(--app-surface-strong)] hover:text-[var(--app-text)] disabled:cursor-not-allowed disabled:opacity-30"
                                    aria-label="Create fewer links"
                                >
                                    <Minus className="h-4 w-4" />
                                </button>
                                <span
                                    className="flex min-w-0 items-center justify-center text-center text-sm font-medium text-[var(--app-text)] tabular-nums"
                                    aria-live="polite"
                                >
                                    {linkNum}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setLinkNum((current) => Math.min(5, current + 1))}
                                    disabled={isLoading || linkNum === 5}
                                    className="focus-ring flex h-full w-full cursor-pointer items-center justify-center rounded-md text-[var(--app-muted)] transition-colors hover:bg-[var(--app-surface-strong)] hover:text-[var(--app-text)] disabled:cursor-not-allowed disabled:opacity-30"
                                    aria-label="Create more links"
                                >
                                    <Plus className="h-4 w-4" />
                                </button>
                            </div>
                        </fieldset>
                    </div>

                    {/* Main Action Button */}
                    <button
                        type="button"
                        onClick={handleCreate}
                        className={cn(
                            "primary-action group flex min-h-11 w-full cursor-pointer items-center justify-center space-x-2 rounded-lg px-5 text-sm font-medium transition-colors select-none sm:ml-auto sm:w-auto sm:min-w-[200px]",
                            isLoading && "opacity-80"
                        )}
                        disabled={isLoading}
                    >
                        {isLoading ? (
                            <span className="flex items-center gap-2">
                                {(() => {
                                    const Icon = LOADING_STEPS[loadingStep].icon;
                                    return <Icon className="h-4 w-4 animate-pulse" />;
                                })()}
                                <span>{LOADING_STEPS[loadingStep].text}</span>
                            </span>
                        ) : (
                            <span className="flex items-center gap-2">
                                Seal the Secret <ArrowRight className="h-4 w-4" />
                            </span>
                        )}
                    </button>
                </div>
            )}

            {/* Floating transient feedback toast portaled to document.body to escape ancestor filter/transform */}
            {typeof document !== "undefined" &&
                createPortal(
                    <AnimatePresence>
                        {toast && (
                            <div className="pointer-events-none fixed inset-x-0 top-[calc(3.75rem+env(safe-area-inset-top))] z-50 flex justify-center px-4 sm:top-[max(1.375rem,env(safe-area-inset-top))]">
                                <motion.button
                                    key="composer-toast"
                                    type="button"
                                    role={toast.tone === "error" ? "alert" : "status"}
                                    aria-live={toast.tone === "error" ? "assertive" : "polite"}
                                    onClick={dismissToast}
                                    initial={
                                        shouldReduceMotion
                                            ? { opacity: 0 }
                                            : { opacity: 0, y: -8, scale: 0.98 }
                                    }
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={
                                        shouldReduceMotion
                                            ? { opacity: 0 }
                                            : { opacity: 0, y: -6, scale: 0.98 }
                                    }
                                    transition={{
                                        duration: shouldReduceMotion ? 0 : 0.16,
                                        ease: [0.16, 1, 0.3, 1],
                                    }}
                                    className={cn(
                                        "focus-ring pointer-events-auto inline-flex h-9 max-w-full cursor-pointer items-center gap-2 rounded-lg border bg-[var(--app-surface)] px-3 text-xs font-medium text-[var(--app-text)] shadow-[0_4px_16px_var(--app-shadow)] backdrop-blur-md select-none",
                                        toast.tone === "error"
                                            ? "border-[var(--app-danger-border)]"
                                            : "border-[var(--app-border-strong)]"
                                    )}
                                >
                                    {toast.tone === "error" ? (
                                        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--app-danger)]" />
                                    ) : (
                                        <Info className="h-3.5 w-3.5 shrink-0 text-[var(--app-muted)]" />
                                    )}
                                    <span className="truncate">{toast.message}</span>
                                </motion.button>
                            </div>
                        )}
                    </AnimatePresence>,
                    document.body
                )}
        </div>
    );
}

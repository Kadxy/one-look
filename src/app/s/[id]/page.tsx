"use client";

import Link from "next/link";
import { use, useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
    ArrowRight,
    Check,
    Copy,
    Download,
    EyeOff,
    Loader2,
    LockOpen,
    ShieldPlus,
} from "lucide-react";
import { decryptData, decryptToBytes } from "@/lib/crypto";
import {
    formatFileSize,
    isPreviewableImage,
    unpackFilesFromBytes,
    type DecryptedFileItem,
} from "@/lib/files";
import { createZipFromBlobs } from "@/lib/zip";
import { cn, copyToClipboard as copyText, downloadTextFile, triggerDownload } from "@/lib/utils";
import { BurnResponse } from "@/app/api/burn/route";
import { SecretTypes } from "@/lib/constants";
import { PageBackdrop, SiteHeader } from "@/components/SiteChrome";
import { FileThumbnail } from "@/components/FileThumbnail";

const REVEAL_MINIMUM_MS = 320;

export default function ViewSecretPage({ params }: { params: Promise<{ id: string }> }) {
    const shouldReduceMotion = useReducedMotion();
    const { id } = use(params);

    const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
    const [errorMsg, setErrorMsg] = useState("");
    const [secretContent, setSecretContent] = useState("");
    const [secretFiles, setSecretFiles] = useState<DecryptedFileItem[]>([]);
    const [downloadedIds, setDownloadedIds] = useState<Set<string>>(() => new Set());
    const [isZipping, setIsZipping] = useState(false);
    const [zipDownloaded, setZipDownloaded] = useState(false);
    const [isCopied, setIsCopied] = useState(false);
    const [inputKey, setInputKey] = useState("");
    const [urlKey, setUrlKey] = useState("");
    const [secretType, setSecretType] = useState<SecretTypes>(SecretTypes.TEXT);
    const [isHashChecked, setIsHashChecked] = useState(false);

    const objectUrlsRef = useRef<string[]>([]);

    useEffect(() => {
        if (window.location.hash) {
            setUrlKey(window.location.hash.substring(1));
        }
        setIsHashChecked(true);
    }, []);

    useEffect(() => {
        return () => {
            for (const url of objectUrlsRef.current) {
                URL.revokeObjectURL(url);
            }
            objectUrlsRef.current = [];
        };
    }, []);

    const hasUndownloadedFiles =
        status === "success" &&
        secretType === SecretTypes.FILE &&
        secretFiles.length > 0 &&
        downloadedIds.size < secretFiles.length;

    useEffect(() => {
        if (!hasUndownloadedFiles) return;
        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = "";
        };
        window.addEventListener("beforeunload", handleBeforeUnload);
        return () => window.removeEventListener("beforeunload", handleBeforeUnload);
    }, [hasUndownloadedFiles]);

    const handleBurn = async () => {
        if (!isHashChecked) return;
        const key = urlKey || inputKey;

        if (!key) {
            setStatus("error");
            setErrorMsg("A decryption key is required.");
            return;
        }

        setStatus("loading");
        const startedAt = Date.now();

        try {
            const response = await fetch("/api/burn", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id }),
            });

            if (response.status === 404) {
                throw new Error("This secret has already been opened or has expired.");
            }
            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.error || "Unable to retrieve this secret.");
            }

            const payload = (await response.json()) as BurnResponse;

            setSecretType(payload.secretType);
            if (payload.secretType === SecretTypes.FILE) {
                const decryptedBytes = await decryptToBytes(payload.data, payload.iv, key);
                if (decryptedBytes.byteLength === 0) {
                    throw new Error("The decrypted secret was empty.");
                }
                const files = unpackFilesFromBytes(decryptedBytes);

                for (const url of objectUrlsRef.current) {
                    URL.revokeObjectURL(url);
                }
                objectUrlsRef.current = files.map((file) => file.objectUrl);

                setSecretFiles(files);
                setDownloadedIds(new Set());
                setZipDownloaded(false);
            } else {
                const decryptedContent = await decryptData(payload.data, payload.iv, key);
                if (!decryptedContent) throw new Error("The decrypted secret was empty.");
                setSecretContent(decryptedContent);
            }

            if (!shouldReduceMotion) {
                const remaining = Math.max(0, REVEAL_MINIMUM_MS - (Date.now() - startedAt));
                await new Promise((resolve) => setTimeout(resolve, remaining));
            }
            setStatus("success");
        } catch (error: unknown) {
            console.error(error);
            setStatus("error");
            setErrorMsg(error instanceof Error ? error.message : "Unable to open this secret.");
        }
    };

    const copyContent = () => {
        copyText(secretContent);
        setIsCopied(true);
        window.setTimeout(() => setIsCopied(false), 2000);
    };

    const downloadTextSecret = () => {
        downloadTextFile(secretContent, `secret-${id}.txt`);
    };

    const downloadSingleFile = (file: DecryptedFileItem) => {
        triggerDownload(file.objectUrl, file.name);
        setDownloadedIds((prev) => {
            const next = new Set(prev);
            next.add(file.id);
            return next;
        });
    };

    const downloadAllAsZip = async () => {
        if (secretFiles.length === 0 || isZipping) return;
        setIsZipping(true);
        try {
            const zipBlob = await createZipFromBlobs(
                secretFiles.map((file) => ({ name: file.name, blob: file.blob }))
            );
            const zipUrl = URL.createObjectURL(zipBlob);
            triggerDownload(zipUrl, `one-look-${id}.zip`);
            window.setTimeout(() => URL.revokeObjectURL(zipUrl), 60_000);
            setDownloadedIds(new Set(secretFiles.map((file) => file.id)));
            setZipDownloaded(true);
        } catch (err) {
            console.error("Failed to package archive", err);
        } finally {
            setIsZipping(false);
        }
    };

    const singleFile = secretFiles.length === 1 ? secretFiles[0] : null;
    const totalDecryptedSize = secretFiles.reduce((sum, file) => sum + file.size, 0);

    return (
        <main className="relative flex min-h-[100svh] flex-col overflow-x-hidden bg-[var(--app-bg)] text-[var(--app-text)]">
            <PageBackdrop />
            <SiteHeader subtle={status !== "idle"} />

            <section className="safe-page-gutters safe-page-bottom relative z-10 mx-auto flex w-full max-w-xl flex-1 flex-col pt-4 sm:pt-6">
                <div className="my-auto w-full pb-6 sm:pb-8">
                    {(status === "idle" || status === "loading") && (
                        <motion.section
                            initial={{ y: shouldReduceMotion ? 0 : 8, opacity: 0 }}
                            animate={{ y: 0, opacity: 1 }}
                            transition={{ duration: shouldReduceMotion ? 0 : 0.22, ease: "easeOut" }}
                            className="app-surface rounded-2xl p-5 text-center sm:p-7"
                            aria-busy={status === "loading"}
                        >
                            <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-strong)] text-[var(--app-text-soft)]">
                                <EyeOff className="h-5 w-5" />
                            </span>

                            <h1 className="mt-5 text-2xl font-semibold tracking-[-0.03em] text-[var(--app-text)] sm:text-[28px]">
                                Reveal one-time secret
                            </h1>
                            <p className="mx-auto mt-2 text-sm leading-6 text-[var(--app-muted)] sm:whitespace-nowrap">
                                Opening it permanently deletes the encrypted data from the server.
                            </p>

                            {!urlKey && isHashChecked && (
                                <div className="mt-6 text-left">
                                    <label
                                        htmlFor="decryption-key"
                                        className="mb-2 block text-xs font-medium text-[var(--app-text-soft)]"
                                    >
                                        Decryption key
                                    </label>
                                    <input
                                        id="decryption-key"
                                        value={inputKey}
                                        onChange={(event) => setInputKey(event.target.value)}
                                        placeholder="Enter decryption key"
                                        autoComplete="off"
                                        autoCapitalize="none"
                                        spellCheck={false}
                                        className="control-surface field-control h-12 w-full rounded-xl px-4 text-center font-mono text-sm text-[var(--app-text)] placeholder:text-[var(--app-muted)]"
                                    />
                                </div>
                            )}

                            <button
                                type="button"
                                onClick={handleBurn}
                                className="primary-action mt-6 flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                                disabled={status === "loading" || (!urlKey && !inputKey.trim())}
                            >
                                {status === "loading" ? (
                                    <>
                                        <Loader2 className="h-4 w-4 animate-spin" />
                                        <span>Decrypting…</span>
                                    </>
                                ) : (
                                    <>
                                        <LockOpen className="h-4 w-4" />
                                        <span>Reveal secret</span>
                                    </>
                                )}
                            </button>
                        </motion.section>
                    )}

                    {status === "success" && (
                        <motion.section
                            initial={{ y: shouldReduceMotion ? 0 : 8, opacity: 0 }}
                            animate={{ y: 0, opacity: 1 }}
                            transition={{ duration: shouldReduceMotion ? 0 : 0.22, ease: "easeOut" }}
                            className="app-surface overflow-hidden rounded-2xl"
                        >
                            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--app-border)] px-5 py-4 sm:px-6">
                                <div className="flex items-center gap-3">
                                    <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--app-border)] bg-[var(--app-surface-strong)] text-[var(--app-text-soft)]">
                                        <LockOpen className="h-4 w-4" />
                                    </span>
                                    <h1 className="text-sm font-medium text-[var(--app-text)]">
                                        Secret decrypted
                                    </h1>
                                </div>
                                <span className="rounded-md border border-[var(--app-border)] bg-[var(--app-surface-strong)] px-2 py-1 text-xs text-[var(--app-muted)]">
                                    Deleted from server
                                </span>
                            </div>

                            <div className="space-y-3 p-4 sm:p-5">
                                {secretType === SecretTypes.TEXT && (
                                    <>
                                        <pre className="control-surface min-h-48 max-h-[48svh] w-full overflow-y-auto whitespace-pre-wrap break-words rounded-xl p-4 font-mono text-sm leading-6 text-[var(--app-text)] sm:p-5">
                                            {secretContent}
                                        </pre>
                                        <div className="grid grid-cols-[1fr_3rem] gap-2">
                                            <button
                                                type="button"
                                                onClick={copyContent}
                                                className="primary-action flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium"
                                            >
                                                {isCopied ? (
                                                    <Check className="h-4 w-4" />
                                                ) : (
                                                    <Copy className="h-4 w-4" />
                                                )}
                                                <span>{isCopied ? "Copied" : "Copy secret"}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={downloadTextSecret}
                                                className="focus-ring control-surface flex h-12 w-12 cursor-pointer items-center justify-center rounded-xl text-[var(--app-muted)] transition-colors hover:text-[var(--app-text)]"
                                                aria-label="Download secret as a text file"
                                            >
                                                <Download className="h-5 w-5" />
                                            </button>
                                        </div>
                                    </>
                                )}

                                {secretType === SecretTypes.FILE && singleFile && (
                                    <>
                                        {isPreviewableImage(singleFile.type) ? (
                                            <div className="control-surface overflow-hidden rounded-xl">
                                                <div className="flex items-center justify-center bg-[var(--app-hover)] p-3 sm:p-4">
                                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                                    <img
                                                        src={singleFile.objectUrl}
                                                        alt={singleFile.name}
                                                        className="max-h-64 w-auto max-w-full rounded-lg object-contain"
                                                    />
                                                </div>
                                                <div className="flex items-center justify-between gap-3 border-t border-[var(--app-border)] px-4 py-3">
                                                    <p
                                                        className="min-w-0 truncate text-sm font-medium text-[var(--app-text)]"
                                                        title={singleFile.name}
                                                    >
                                                        {singleFile.name}
                                                    </p>
                                                    <span className="shrink-0 text-xs text-[var(--app-muted)] tabular-nums">
                                                        {formatFileSize(singleFile.size)}
                                                    </span>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="control-surface flex items-center gap-3.5 rounded-xl px-4 py-4">
                                                <FileThumbnail
                                                    name={singleFile.name}
                                                    mimeType={singleFile.type}
                                                    size="md"
                                                />
                                                <div className="min-w-0 flex-1 text-left">
                                                    <p
                                                        className="break-words text-sm font-medium leading-5 text-[var(--app-text)]"
                                                        title={singleFile.name}
                                                    >
                                                        {singleFile.name}
                                                    </p>
                                                    <p className="mt-1 text-xs leading-4 text-[var(--app-muted)] tabular-nums">
                                                        {formatFileSize(singleFile.size)}
                                                        {singleFile.type ? ` (${singleFile.type})` : ""}
                                                    </p>
                                                </div>
                                            </div>
                                        )}

                                        <button
                                            type="button"
                                            onClick={() => downloadSingleFile(singleFile)}
                                            className="primary-action flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium"
                                        >
                                            {downloadedIds.has(singleFile.id) ? (
                                                <>
                                                    <Check className="h-4 w-4" />
                                                    <span>Download again</span>
                                                </>
                                            ) : (
                                                <>
                                                    <Download className="h-4 w-4" />
                                                    <span>Download file</span>
                                                </>
                                            )}
                                        </button>
                                    </>
                                )}

                                {secretType === SecretTypes.FILE && secretFiles.length > 1 && (
                                    <>
                                        <div className="control-surface overflow-hidden rounded-xl">
                                            <div className="flex items-center justify-between gap-3 border-b border-[var(--app-border)] bg-[var(--app-hover)] px-3.5 py-2.5 text-xs select-none sm:px-4">
                                                <span className="font-medium text-[var(--app-text-soft)] tabular-nums">
                                                    {secretFiles.length} files
                                                </span>
                                                <span className="text-[var(--app-muted)] tabular-nums">
                                                    {formatFileSize(totalDecryptedSize)} total
                                                </span>
                                            </div>

                                            <ul
                                                aria-label="Decrypted files"
                                                className="file-list-scroll max-h-[42svh] divide-y divide-[var(--app-border)] overflow-y-auto overscroll-contain"
                                            >
                                                {secretFiles.map((file) => {
                                                    const isSaved = downloadedIds.has(file.id);
                                                    return (
                                                        <li
                                                            key={file.id}
                                                            className="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-[var(--app-hover)] sm:px-4"
                                                        >
                                                            <FileThumbnail
                                                                name={file.name}
                                                                mimeType={file.type}
                                                                previewUrl={
                                                                    isPreviewableImage(file.type)
                                                                        ? file.objectUrl
                                                                        : null
                                                                }
                                                                size="sm"
                                                            />
                                                            <div className="min-w-0 flex-1 text-left">
                                                                <p
                                                                    className="truncate text-[13.5px] font-medium leading-5 text-[var(--app-text)]"
                                                                    title={file.name}
                                                                >
                                                                    {file.name}
                                                                </p>
                                                                <p className="mt-0.5 text-xs leading-4 text-[var(--app-muted)] tabular-nums">
                                                                    {formatFileSize(file.size)}
                                                                </p>
                                                            </div>
                                                            <button
                                                                type="button"
                                                                onClick={() => downloadSingleFile(file)}
                                                                className={cn(
                                                                    "focus-ring flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors",
                                                                    isSaved
                                                                        ? "bg-[var(--app-hover-strong)] text-[var(--app-text)]"
                                                                        : "text-[var(--app-muted)] hover:bg-[var(--app-hover-strong)] hover:text-[var(--app-text)]"
                                                                )}
                                                                aria-label={
                                                                    isSaved
                                                                        ? `Download ${file.name} again`
                                                                        : `Download ${file.name}`
                                                                }
                                                                title={isSaved ? "Downloaded" : "Download file"}
                                                            >
                                                                {isSaved ? (
                                                                    <Check className="h-4 w-4" />
                                                                ) : (
                                                                    <Download className="h-4 w-4" />
                                                                )}
                                                            </button>
                                                        </li>
                                                    );
                                                })}
                                            </ul>
                                        </div>

                                        <button
                                            type="button"
                                            onClick={downloadAllAsZip}
                                            disabled={isZipping}
                                            className="primary-action flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
                                        >
                                            {isZipping ? (
                                                <>
                                                    <Loader2 className="h-4 w-4 animate-spin" />
                                                    <span>Preparing archive…</span>
                                                </>
                                            ) : zipDownloaded ? (
                                                <>
                                                    <Check className="h-4 w-4" />
                                                    <span>Download all again (.zip)</span>
                                                </>
                                            ) : (
                                                <>
                                                    <Download className="h-4 w-4" />
                                                    <span>Download all (.zip)</span>
                                                </>
                                            )}
                                        </button>
                                    </>
                                )}
                            </div>
                        </motion.section>
                    )}

                    {status === "success" && (
                        <Link
                            href="/"
                            className="focus-ring mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] px-4 text-sm text-[var(--app-muted)] transition-colors hover:border-[var(--app-muted)] hover:text-[var(--app-text)]"
                        >
                            <ShieldPlus className="h-4 w-4" />
                            <span>Secure another secret</span>
                            <ArrowRight className="h-4 w-4" />
                        </Link>
                    )}

                    {status === "error" && (
                        <motion.section
                            initial={{ y: shouldReduceMotion ? 0 : 8, opacity: 0 }}
                            animate={{ y: 0, opacity: 1 }}
                            className="app-surface rounded-2xl p-5 text-center sm:p-7"
                        >
                            <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-strong)] text-[var(--app-muted)]">
                                <EyeOff className="h-5 w-5" />
                            </span>
                            <h1 className="mt-5 text-xl font-semibold text-[var(--app-text)]">
                                Secret unavailable
                            </h1>
                            <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-[var(--app-muted)]">
                                {errorMsg}
                            </p>
                            <Link
                                href="/"
                                className="primary-action mt-6 flex min-h-12 w-full items-center justify-center rounded-xl px-4 text-sm font-medium"
                            >
                                Create a new secret
                            </Link>
                        </motion.section>
                    )}
                </div>
            </section>
        </main>
    );
}

"use client";

import { useState } from "react";
import {
    FileArchive,
    FileCode2,
    FileText,
    Image as ImageIcon,
    KeyRound,
    Music,
    Video,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getFileCategory, type FileCategory } from "@/lib/files";

function CategoryIcon({ category, className }: { category: FileCategory; className?: string }) {
    switch (category) {
        case "image":
            return <ImageIcon className={className} />;
        case "video":
            return <Video className={className} />;
        case "audio":
            return <Music className={className} />;
        case "archive":
            return <FileArchive className={className} />;
        case "code":
            return <FileCode2 className={className} />;
        case "key":
            return <KeyRound className={className} />;
        default:
            return <FileText className={className} />;
    }
}

export function FileThumbnail({
    name,
    mimeType,
    previewUrl,
    size = "sm",
}: {
    name: string;
    mimeType: string;
    previewUrl?: string | null;
    size?: "sm" | "md";
}) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const showPreview = Boolean(previewUrl && failedUrl !== previewUrl);
    const category = getFileCategory(mimeType, name);

    const frameClass =
        size === "md"
            ? "h-11 w-11 rounded-xl"
            : "h-9 w-9 rounded-lg";

    const iconClass =
        size === "md"
            ? "h-5 w-5 text-[var(--app-muted)]"
            : "h-4 w-4 text-[var(--app-muted)]";

    return (
        <span
            className={cn(
                "flex shrink-0 items-center justify-center overflow-hidden border border-[var(--app-border)] bg-[var(--app-surface-strong)]",
                frameClass
            )}
            aria-hidden="true"
        >
            {showPreview && previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                    src={previewUrl}
                    alt=""
                    onError={() => setFailedUrl(previewUrl)}
                    className="h-full w-full object-cover"
                />
            ) : (
                <CategoryIcon category={category} className={iconClass} />
            )}
        </span>
    );
}

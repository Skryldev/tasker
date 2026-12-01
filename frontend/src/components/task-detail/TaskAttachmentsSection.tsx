import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Download,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  Loader2,
  Paperclip,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatBytes } from "./task-utils";

export interface AttachmentItemData {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  uploaded_by?: { display_name: string } | null;
}

function AttachmentIcon({ mimeType }: { mimeType: string }) {
  if (mimeType.startsWith("image/")) {
    return <FileImage className="h-4 w-4 text-primary" aria-hidden />;
  }
  if (
    mimeType.includes("zip") ||
    mimeType.includes("tar") ||
    mimeType.includes("gzip") ||
    mimeType.includes("compressed")
  ) {
    return <FileArchive className="h-4 w-4 text-warning" aria-hidden />;
  }
  if (
    mimeType.includes("json") ||
    mimeType.includes("javascript") ||
    mimeType.includes("typescript") ||
    mimeType.includes("xml") ||
    mimeType.includes("yaml")
  ) {
    return <FileCode2 className="h-4 w-4 text-info" aria-hidden />;
  }
  if (mimeType.startsWith("text/") || mimeType.includes("pdf")) {
    return <FileText className="h-4 w-4 text-muted-foreground" aria-hidden />;
  }
  return <Paperclip className="h-4 w-4 text-muted-foreground" aria-hidden />;
}

/**
 * First-class Attachments section with file-type icons, drag-and-drop upload
 * (on full page), upload loading state, download link, and accessible removal.
 * Keeps cookie-authenticated streaming downloads without loading files into memory.
 */
export function TaskAttachmentsSection({
  readOnly,
  items,
  uploading,
  onUpload,
  onDelete,
  variant = "page",
}: {
  readOnly: boolean;
  items: AttachmentItemData[];
  uploading?: boolean;
  onUpload: (file: File) => void;
  onDelete: (attachmentId: string) => void;
  variant?: "page" | "compact";
}) {
  const { t } = useTranslation("tasks");
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);

  const isPage = variant === "page";

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file && !readOnly) onUpload(file);
  };

  return (
    <section
      className={cn(
        isPage
          ? "rounded-lg border border-border/80 bg-card/40"
          : "mt-5",
      )}
      aria-label={t("detail.attachments.aria")}
      data-testid="task-attachments"
      onDragOver={(e) => {
        if (!isPage || readOnly) return;
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        if (!isPage || readOnly) return;
        e.preventDefault();
        setDragActive(false);
        handleFiles(e.dataTransfer.files);
      }}
    >
      <div
        className={cn(
          "relative flex items-center justify-between gap-2",
          isPage
            ? "border-b border-border/70 px-4 py-2.5 sm:px-5"
            : "mb-2",
        )}
      >
        <h3
          className={cn(
            "flex items-center gap-2 font-semibold",
            isPage
              ? "text-xs uppercase tracking-wide text-muted-foreground"
              : "text-xs text-foreground",
          )}
        >
          <Paperclip className="h-3.5 w-3.5" aria-hidden />
          <span>{t("detail.attachments.title", { count: items.length })}</span>
        </h3>

        {!readOnly ? (
          <>
            <input
              ref={inputRef}
              type="file"
              className="sr-only"
              onChange={(e) => {
                handleFiles(e.target.files);
                e.target.value = "";
              }}
              aria-label={t("detail.attachments.uploadAria")}
            />
            {isPage ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={uploading}
                onClick={() => inputRef.current?.click()}
                data-testid="attachment-upload"
              >
                {uploading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    {t("detail.attachments.uploading")}
                  </>
                ) : (
                  <>
                    <Upload className="h-3.5 w-3.5" aria-hidden />
                    {t("detail.attachments.upload")}
                  </>
                )}
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={uploading}
                aria-label={t("detail.attachments.uploadAria")}
                onClick={() => inputRef.current?.click()}
                data-testid="attachment-upload"
              >
                {uploading ? <Loader2 className="animate-spin" /> : <Plus />}
              </Button>
            )}
          </>
        ) : null}
      </div>

      <div
        className={cn(
          isPage ? "px-4 py-3.5 sm:px-5" : "",
          dragActive && "bg-primary/5 ring-2 ring-inset ring-primary/40",
        )}
      >
        {items.length === 0 ? (
          isPage && !readOnly ? (
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="flex w-full items-center justify-center gap-2 rounded-md border border-dashed border-border/80 px-4 py-4 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:bg-accent/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{t("detail.attachments.dropHint")}</span>
            </button>
          ) : (
            <p className="text-xs text-muted-foreground">
              {readOnly ? t("detail.attachments.emptyReadOnly") : t("detail.attachments.empty")}
            </p>
          )
        ) : (
          <ul className="divide-y divide-border/60 rounded-md border border-border/70 bg-background/40">
            {items.map((a) => (
              <li
                key={a.id}
                className="group flex items-center gap-2.5 px-3 py-2 text-xs transition-colors hover:bg-accent/35"
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/40">
                  <AttachmentIcon mimeType={a.mime_type} />
                </span>
                <div className="min-w-0 flex-1">
                  <a
                    href={api.attachmentUrl(a.id)}
                    dir="auto"
                    className="block truncate font-medium text-foreground hover:text-primary hover:underline"
                    download
                    data-testid={`attachment-${a.id}`}
                  >
                    {a.filename}
                  </a>
                  <p className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                    <span dir="ltr" className="tabular-nums">
                      {formatBytes(a.size_bytes)}
                    </span>
                    {a.uploaded_by ? (
                      <>
                        <span aria-hidden>·</span>
                        <span className="truncate">{a.uploaded_by.display_name}</span>
                      </>
                    ) : null}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <a
                    href={api.attachmentUrl(a.id)}
                    download
                    aria-label={t("detail.attachments.downloadAria", { name: a.filename })}
                    className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </a>
                  {!readOnly ? (
                    <button
                      type="button"
                      aria-label={t("detail.attachments.deleteAria", { name: a.filename })}
                      onClick={() => onDelete(a.id)}
                      className="rounded p-1 text-muted-foreground opacity-80 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100"
                      data-testid={`attachment-delete-${a.id}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlignLeft, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/badge";
import { renderMarkdown } from "@/lib/markdown";
import { cn } from "@/lib/utils";

const MarkdownEditor = lazy(() =>
  import("@/components/app/MarkdownEditor").then((m) => ({ default: m.MarkdownEditor })),
);

/**
 * First-class task Description block.
 * - Full-page variant: structured section with explicit Edit button, comfortable
 *   max-w-[70ch] reading measure, and Save/Cancel controls with dirty indicator.
 * - Compact variant (Quick Preview): click-to-edit inline surface.
 * Resets edit state cleanly whenever `taskId` changes so switching tasks never
 * leaks stale drafts.
 */
export function TaskDescription({
  taskId,
  value,
  readOnly,
  onCommit,
  variant = "page",
}: {
  taskId: string;
  value: string;
  readOnly: boolean;
  onCommit: (description: string) => void;
  variant?: "page" | "compact";
}) {
  const { t } = useTranslation("tasks");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setEditing(false);
    setDraft(value);
  }, [taskId, value]);

  const start = () => {
    if (readOnly) return;
    setDraft(value);
    setEditing(true);
  };

  const cancel = () => {
    setDraft(value);
    setEditing(false);
  };

  const commit = () => {
    setEditing(false);
    if (draft !== value) onCommit(draft);
  };

  const isDirty = editing && draft !== value;
  const isPage = variant === "page";

  if (!isPage) {
    if (editing) {
      return (
        <div className="mt-3" data-testid="description-editor">
          <Suspense fallback={<Skeleton className="h-28 w-full" />}>
            <MarkdownEditor
              value={draft}
              onChange={setDraft}
              onSubmit={commit}
              onCancel={cancel}
              rows={5}
              ariaLabel={t("detail.description.editAria")}
              autoFocus
              testId="description-markdown"
            />
          </Suspense>
        </div>
      );
    }
    if (readOnly) {
      return (
        <div className="mt-3" data-testid="task-description">
          {value ? (
            <div dir="auto" className="px-2 py-1.5 text-sm leading-relaxed text-foreground/90">
              {renderMarkdown(value, "desc")}
            </div>
          ) : null}
        </div>
      );
    }
    return (
      <div
        className="mt-3 rounded-md transition-colors duration-100 hover:bg-accent/40"
        data-testid="task-description"
      >
        {value ? (
          <button
            type="button"
            onClick={start}
            dir="auto"
            className="w-full px-2 py-1.5 text-start text-sm leading-relaxed text-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={t("detail.description.editAria")}
          >
            {renderMarkdown(value, "desc")}
          </button>
        ) : (
          <button
            type="button"
            onClick={start}
            className="w-full px-2 py-1.5 text-start text-sm text-muted-foreground/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="description-empty"
          >
            {t("detail.description.add")}
          </button>
        )}
      </div>
    );
  }

  return (
    <section
      aria-label={t("detail.description.title")}
      className="rounded-lg border border-border/80 bg-card/40"
      data-testid="task-description"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5 sm:px-5">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <AlignLeft className="h-3.5 w-3.5" aria-hidden />
          {t("detail.description.title")}
        </h2>
        {!readOnly && !editing ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={start}
            title={t("detail.description.editAria")}
            data-testid="description-edit-btn"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden />
            {t("detail.description.edit")}
          </Button>
        ) : null}
      </div>

      <div className="px-4 py-4 sm:px-5">
        {editing ? (
          <div className="space-y-3" data-testid="description-editor">
            <Suspense fallback={<Skeleton className="h-36 w-full" />}>
              <MarkdownEditor
                value={draft}
                onChange={setDraft}
                onSubmit={commit}
                onCancel={cancel}
                rows={6}
                ariaLabel={t("detail.description.editAria")}
                autoFocus
                testId="description-markdown"
              />
            </Suspense>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-2xs text-muted-foreground">
                {isDirty ? t("detail.description.unsavedHint") : null}
              </span>
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={cancel}>
                  {t("detail.description.cancel")}
                </Button>
                <Button type="button" size="sm" onClick={commit} data-testid="description-save-btn">
                  {t("detail.description.save")}
                </Button>
              </div>
            </div>
          </div>
        ) : value ? (
          readOnly ? (
            <div
              dir="auto"
              className="max-w-[70ch] text-sm leading-relaxed text-foreground/95"
            >
              {renderMarkdown(value, "desc")}
            </div>
          ) : (
            <button
              type="button"
              onClick={start}
              dir="auto"
              title={t("detail.description.editAria")}
              className={cn(
                "block w-full max-w-[70ch] rounded-md px-1.5 py-1 text-start text-sm leading-relaxed text-foreground/95",
                "transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              )}
            >
              {renderMarkdown(value, "desc")}
            </button>
          )
        ) : readOnly ? (
          <p className="text-xs text-muted-foreground">{t("detail.description.emptyReadOnly")}</p>
        ) : (
          <button
            type="button"
            onClick={start}
            data-testid="description-empty"
            className="flex w-full flex-col items-start gap-0.5 rounded-md border border-dashed border-border/80 px-3.5 py-3 text-start transition-colors hover:border-primary/40 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="text-sm font-medium text-muted-foreground">
              {t("detail.description.add")}
            </span>
            <span className="text-2xs text-muted-foreground/80">
              {t("detail.description.emptyHint")}
            </span>
          </button>
        )}
      </div>
    </section>
  );
}

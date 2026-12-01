import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, CheckSquare, Pencil, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/badge";
import { cn, formatNumber } from "@/lib/utils";

export interface ChecklistItemData {
  id: string;
  title: string;
  is_checked: boolean;
}

export interface TaskProgressData {
  subtasks_total: number;
  subtasks_closed: number;
  checklist_total: number;
  checklist_checked: number;
  progress_pct?: number | null;
}

/**
 * First-class Checklist component shared across full-page workspace and Quick Preview.
 * Supports toggle, inline item title edit (backed by PATCH /checklist/:itemId),
 * delete, quick-add creation, and clean progress indication.
 */
export function TaskChecklistSection({
  taskId,
  readOnly,
  items,
  isLoading,
  progress,
  onCreate,
  onToggle,
  onRename,
  onDelete,
  variant = "page",
}: {
  taskId: string;
  readOnly: boolean;
  items: ChecklistItemData[];
  isLoading: boolean;
  progress?: TaskProgressData | null;
  onCreate: (title: string) => void;
  onToggle: (itemId: string, checked: boolean) => void;
  onRename: (itemId: string, title: string) => void;
  onDelete: (itemId: string) => void;
  variant?: "page" | "compact";
}) {
  const { t } = useTranslation("tasks");
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");

  useEffect(() => {
    setDraft("");
    setEditingId(null);
    setEditTitle("");
  }, [taskId]);

  const submitNew = (e: React.FormEvent) => {
    e.preventDefault();
    const title = draft.trim();
    if (!title) return;
    onCreate(title);
    setDraft("");
  };

  const commitRename = (item: ChecklistItemData) => {
    const next = editTitle.trim();
    setEditingId(null);
    if (!next || next === item.title) return;
    onRename(item.id, next);
  };

  const total = (progress?.subtasks_total ?? 0) + (progress?.checklist_total ?? items.length);
  const done =
    (progress?.subtasks_closed ?? 0) +
    (progress?.checklist_checked ?? items.filter((i) => i.is_checked).length);
  const pct = progress?.progress_pct ?? (total > 0 ? Math.round((done / total) * 100) : null);

  const isPage = variant === "page";

  return (
    <section
      className={cn(
        isPage
          ? "rounded-lg border border-border/80 bg-card/40"
          : "mt-5",
      )}
      aria-label={t("detail.checklist.aria")}
      data-testid="task-checklist"
    >
      <div
        className={cn(
          "flex items-center justify-between gap-2",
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
          <CheckSquare className="h-3.5 w-3.5" aria-hidden />
          <span>{t("detail.checklist.title")}</span>
          <span className="font-normal tabular-nums text-muted-foreground">
            ({formatNumber(done)}/{formatNumber(total)})
          </span>
        </h3>
        {pct !== null && pct !== undefined ? (
          <span
            className="text-2xs font-medium tabular-nums text-muted-foreground"
            data-testid="checklist-progress"
          >
            {pct}%
          </span>
        ) : null}
      </div>

      <div className={cn(isPage ? "space-y-3 px-4 py-3.5 sm:px-5" : "space-y-2")}>
        {total > 0 ? (
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={pct ?? 0}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t("detail.checklist.progressAria")}
          >
            <div
              className="h-full rounded-full bg-success transition-[width] duration-200"
              style={{ width: `${pct ?? 0}%` }}
            />
          </div>
        ) : null}

        {isLoading ? (
          <div className="space-y-1.5" aria-busy="true">
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-7 w-5/6" />
          </div>
        ) : items.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {readOnly ? t("detail.checklist.emptyReadOnly") : t("detail.checklist.empty")}
          </p>
        ) : (
          <ul className="divide-y divide-border/50">
            {items.map((item) => {
              const isEditing = editingId === item.id;
              return (
                <li
                  key={item.id}
                  className="group flex items-center gap-2.5 py-1.5 text-sm transition-colors first:pt-0.5 last:pb-0.5"
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={item.is_checked}
                    aria-label={t("detail.checklist.toggleAria", { title: item.title })}
                    disabled={readOnly}
                    onClick={() => onToggle(item.id, !item.is_checked)}
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      item.is_checked
                        ? "border-success bg-success text-success-foreground"
                        : "border-muted-foreground/45 hover:border-foreground/70",
                      readOnly && "cursor-default opacity-70",
                    )}
                    data-testid={`checklist-toggle-${item.id}`}
                  >
                    {item.is_checked ? <Check className="h-3 w-3" /> : null}
                  </button>

                  {isEditing ? (
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <Input
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitRename(item);
                          }
                          if (e.key === "Escape") setEditingId(null);
                        }}
                        maxLength={200}
                        dir="auto"
                        autoFocus
                        className="h-7 text-sm"
                        aria-label={t("detail.checklist.editAria", { title: item.title })}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => commitRename(item)}
                        aria-label={t("detail.description.save")}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setEditingId(null)}
                        aria-label={t("detail.description.cancel")}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <>
                      <span
                        dir="auto"
                        className={cn(
                          "min-w-0 flex-1 truncate",
                          item.is_checked && "text-muted-foreground line-through",
                        )}
                      >
                        {item.title}
                      </span>
                      {!readOnly ? (
                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                          <button
                            type="button"
                            aria-label={t("detail.checklist.editAria", { title: item.title })}
                            onClick={() => {
                              setEditingId(item.id);
                              setEditTitle(item.title);
                            }}
                            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            data-testid={`checklist-edit-${item.id}`}
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={t("detail.checklist.deleteAria", { title: item.title })}
                            onClick={() => onDelete(item.id)}
                            className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            data-testid={`checklist-delete-${item.id}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : null}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {!readOnly ? (
          <form onSubmit={submitNew} className="flex items-center gap-2 pt-1">
            <Input
              type="text"
              dir="auto"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t("detail.checklist.placeholder")}
              maxLength={200}
              aria-label={t("detail.checklist.newItemAria")}
              className="h-8 text-xs"
              data-testid="checklist-input"
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              aria-label={t("detail.checklist.addAria")}
              disabled={!draft.trim()}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </form>
        ) : null}
      </div>
    </section>
  );
}

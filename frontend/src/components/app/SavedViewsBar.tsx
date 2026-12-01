import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ArchiveRestore,
  Bookmark,
  Copy,
  Landmark,
  MoreHorizontal,
  Save,
  Share2,
  Star,
  Trash2,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { useApiErrorMessage } from "@/i18n/useApiError";
import {
  useCreateSavedView,
  useDeleteSavedView,
  useDuplicateSavedView,
  useSavedViews,
  useUpdateSavedView,
} from "@/api/hooks-search";
import type { SavedView, SavedViewCreate } from "@/api/search";
import type { FilterGroup } from "@/lib/filters";

/**
 * Saved-view picker for the project task list (Phase 16 WS A1): lists the
 * caller's personal views plus team-shared views for the team, applies the
 * selected view's filter/sort, and manages the lifecycle (save, save-as,
 * default, share/unshare, rename, duplicate, archive, delete).
 */
export function SavedViewsBar({
  teamId,
  activeViewId,
  activeFilter,
  sort,
  order,
  onApplyView,
  onClear,
  canManageTeamViews,
}: {
  teamId: string;
  /** The saved view currently applied (null = ad-hoc filters). */
  activeViewId: string | null;
  activeFilter: FilterGroup | null;
  sort: string;
  order: "asc" | "desc";
  onApplyView: (view: SavedView | null) => void;
  onClear: () => void;
  /** Managers+ may edit team-shared views they do not own. */
  canManageTeamViews: boolean;
}) {
  const { t } = useTranslation(["search", "common"]);
  const { push } = useToast();
  const apiError = useApiErrorMessage();
  const views = useSavedViews(teamId);
  const createView = useCreateSavedView(teamId);
  const updateView = useUpdateSavedView(teamId);
  const deleteView = useDeleteSavedView(teamId);
  const duplicateView = useDuplicateSavedView(teamId);

  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsName, setSaveAsName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<SavedView | null>(null);
  const [archivedVisible, setArchivedVisible] = useState(false);

  const items = views.data?.items ?? [];
  const visible = items.filter((v) => (archivedVisible ? true : !v.archived_at));
  const personal = visible.filter((v) => v.scope === "personal");
  const team = visible.filter((v) => v.scope === "team");

  const notifyError = (e: unknown) => push("error", apiError(e));

  const saveCurrent = () => {
    setSaveAsName("");
    setSaveAsOpen(true);
  };

  const submitSaveAs = async () => {
    if (!activeFilter) return;
    try {
      const created = await createView.mutateAsync({
        team_id: teamId,
        name: saveAsName.trim(),
        scope: "personal",
        filter: activeFilter,
        sort: sort as SavedViewCreate["sort"],
        order_dir: order,
        is_default: false,
      });
      setSaveAsOpen(false);
      onApplyView(created);
      push("success", t("search:views.saved"));
    } catch (e) {
      notifyError(e);
    }
  };

  const patch = async (id: string, body: Record<string, unknown>, message?: string) => {
    try {
      const updated = await updateView.mutateAsync({ id, body });
      if (message) push("success", message);
      // Keep the editor in sync when the active view was modified.
      if (activeViewId === id) onApplyView(updated);
    } catch (e) {
      notifyError(e);
    }
  };

  const doDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteView.mutateAsync(deleteTarget.id);
      push("success", t("search:views.deleted"));
      if (activeViewId === deleteTarget.id) onClear();
    } catch (e) {
      notifyError(e);
    } finally {
      setDeleteTarget(null);
    }
  };

  return (
    <div className="flex items-center gap-1.5" data-testid="saved-views-bar">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5"
            data-testid="saved-views-trigger"
            aria-label={t("search:views.open")}
          >
            <Bookmark className="h-3.5 w-3.5" />
            <span className="max-w-40 truncate">
              {activeViewId
                ? items.find((v) => v.id === activeViewId)?.name ?? t("search:views.open")
                : t("search:views.open")}
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuLabel>{t("search:views.personal")}</DropdownMenuLabel>
          {personal.length === 0 ? (
            <div className="px-2 py-1 text-xs text-muted-foreground">{t("search:views.emptyPersonal")}</div>
          ) : (
            personal.map((v) => (
              <ViewRow
                key={v.id}
                view={v}
                active={v.id === activeViewId}
                onApply={onApplyView}
                onDefault={() => patch(v.id, { is_default: true }, t("search:views.defaultSet"))}
                onArchive={() =>
                  patch(
                    v.id,
                    v.archived_at ? { archived: false } : { archived: true },
                    v.archived_at ? t("search:views.restored") : t("search:views.archived"),
                  )
                }
                onDuplicate={async () => {
                  try {
                    const copy = await duplicateView.mutateAsync(v.id);
                    onApplyView(copy);
                    push("success", t("search:views.duplicated"));
                  } catch (e) {
                    notifyError(e);
                  }
                }}
                onDelete={() => setDeleteTarget(v)}
              />
            ))
          )}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t("search:views.teamScope")}</DropdownMenuLabel>
          {team.length === 0 ? (
            <div className="px-2 py-1 text-xs text-muted-foreground">{t("search:views.emptyTeam")}</div>
          ) : (
            team.map((v) => {
              const canEdit = v.owner_id === "" ? canManageTeamViews : true;
              return (
                <ViewRow
                  key={v.id}
                  view={v}
                  active={v.id === activeViewId}
                  onApply={onApplyView}
                  showShareToggle={canManageTeamViews}
                  onToggleShare={() =>
                    patch(
                      v.id,
                      { scope: v.scope === "team" ? "personal" : "team" },
                      v.scope === "team" ? t("search:views.unshared") : t("search:views.shared"),
                    )
                  }
                  // Team-scope views the caller did not create are editable
                  // by managers (enforced server-side too).
                  onRename={
                    canEdit
                      ? (name) => patch(v.id, { name }, t("search:views.renamed"))
                      : undefined
                  }
                  onDefault={() => patch(v.id, { is_default: true }, t("search:views.defaultSet"))}
                  onDuplicate={async () => {
                    try {
                      const copy = await duplicateView.mutateAsync(v.id);
                      onApplyView(copy);
                      push("success", t("search:views.duplicated"));
                    } catch (e) {
                      notifyError(e);
                    }
                  }}
                  onDelete={canEdit ? () => setDeleteTarget(v) : undefined}
                />
              );
            })
          )}
          {items.some((v) => v.archived_at) ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => setArchivedVisible((s) => !s)}
                data-testid="views-toggle-archived"
              >
                <Archive className="me-2 h-3.5 w-3.5" />
                {archivedVisible ? t("search:views.hideArchived") : t("search:views.showArchived")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-1.5"
        onClick={saveCurrent}
        disabled={!activeFilter}
        data-testid="view-save"
        aria-label={t("search:views.saveAs")}
      >
        <Save className="h-3.5 w-3.5" />
        {t("search:views.saveAs")}
      </Button>

      {/* Save-as dialog (prompt-style: name only; filter comes from the
          current editor state). */}
      <ConfirmDialog
        open={saveAsOpen}
        onOpenChange={(open) => {
          setSaveAsOpen(open);
        }}
        title={t("search:views.saveAs")}
        description={t("search:views.saveAsDetail")}
        confirmLabel={t("search:views.saveConfirm")}
        destructive={false}
        pending={createView.isPending}
        onConfirm={() => void submitSaveAs()}
      >
        <Input
          value={saveAsName}
          onChange={(e) => setSaveAsName(e.target.value)}
          maxLength={120}
          dir="auto"
          aria-label={t("search:views.nameLabel")}
          data-testid="view-name-input"
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t("search:views.deleteTitle")}
        description={t("search:views.deleteDetail", {
          name: deleteTarget?.name ?? "",
        })}
        confirmLabel={t("search:views.deleteConfirm")}
        pending={deleteView.isPending}
        onConfirm={() => void doDelete()}
      />
    </div>
  );
}

/** One view row with its per-row actions. */
function ViewRow({
  view,
  active,
  onApply,
  onDefault,
  onArchive,
  onDuplicate,
  onDelete,
  onToggleShare,
  showShareToggle,
  onRename,
}: {
  view: SavedView;
  active: boolean;
  onApply: (view: SavedView) => void;
  onDefault: () => void;
  onArchive?: () => void;
  onDuplicate: () => void;
  onDelete?: () => void;
  onToggleShare?: () => void;
  showShareToggle?: boolean;
  onRename?: (name: string) => void;
}) {
  const { t } = useTranslation(["search", "common"]);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(view.name);

  return (
    <div
      className="flex items-center gap-1 rounded px-2 py-1 text-sm hover:bg-accent"
      data-testid={`view-row-${view.id}`}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-1.5 text-start"
        onClick={() => onApply(view)}
      >
        {view.scope === "team" ? (
          <Users className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <Bookmark className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        )}
        {renaming ? (
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && onRename) {
                onRename(name.trim());
                setRenaming(false);
              }
            }}
            className="h-6"
            aria-label={t("search:views.nameLabel")}
          />
        ) : (
          <span className={active ? "font-medium" : ""} dir="auto">
            {view.name}
          </span>
        )}
        {view.is_default ? <Star className="h-3.5 w-3.5 shrink-0 text-primary" aria-label={t("search:views.defaultBadge")} /> : null}
        {view.archived_at ? (
          <Archive className="h-3 w-3 shrink-0 text-muted-foreground" aria-label={t("search:views.archivedBadge")} />
        ) : null}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            aria-label={t("search:views.rowActions")}
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!view.is_default ? (
            <DropdownMenuItem onSelect={onDefault}>
              <Star className="me-2 h-3.5 w-3.5" />
              {t("search:views.setDefault")}
            </DropdownMenuItem>
          ) : null}
          {onRename ? (
            <DropdownMenuItem
              onSelect={() => {
                setName(view.name);
                setRenaming(true);
              }}
            >
              <Landmark className="me-2 h-3.5 w-3.5" />
              {t("search:views.rename")}
            </DropdownMenuItem>
          ) : null}
          {showShareToggle && onToggleShare ? (
            <DropdownMenuItem onSelect={onToggleShare}>
              <Share2 className="me-2 h-3.5 w-3.5" />
              {view.scope === "team" ? t("search:views.unshare") : t("search:views.share")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={onDuplicate}>
            <Copy className="me-2 h-3.5 w-3.5" />
            {t("search:views.duplicate")}
          </DropdownMenuItem>
          {onArchive ? (
            <DropdownMenuItem onSelect={onArchive}>
              {view.archived_at ? (
                <>
                  <ArchiveRestore className="me-2 h-3.5 w-3.5" />
                  {t("search:views.restore")}
                </>
              ) : (
                <>
                  <Archive className="me-2 h-3.5 w-3.5" />
                  {t("search:views.archive")}
                </>
              )}
            </DropdownMenuItem>
          ) : null}
          {onDelete ? (
            <DropdownMenuItem
              className="text-destructive"
              onSelect={() => onDelete()}
              data-testid={`view-delete-${view.id}`}
            >
              <Trash2 className="me-2 h-3.5 w-3.5" />
              {t("search:views.delete")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { api, ApiError, type AdminUser } from "@/api/client";
import { adminApi } from "@/api/admin-client";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/app/EmptyState";
import { Timestamp } from "@/components/app/Timestamp";
import { PasswordStrengthMeter } from "@/components/settings/PasswordStrengthMeter";
import {
  SettingsField,
  SettingsGroup,
  SettingsSectionHeader,
  SettingsStatusBadge,
} from "@/components/settings/SettingsPrimitives";
import { useToast } from "@/components/ui/toast";
import { formatNumber } from "@/lib/utils";

/**
 * Instance-wide user administration (Owner-only).
 *
 * Accounts are created here without team membership; team assignment happens
 * separately in Team Settings → Members.
 */

const PAGE_SIZE = 50;

const PASSWORD_GENERATOR_ALPHABET = {
  lower: "abcdefghijkmnopqrstuvwxyz",
  upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",
  digit: "23456789",
  special: "-_!",
};

/** Generate a policy-passing temporary password (no dependency added). */
function generateTemporaryPassword(): string {
  const rand = (n: number) => Math.floor(Math.random() * n);
  const parts = [
    Array.from({ length: 4 }, () => PASSWORD_GENERATOR_ALPHABET.lower[rand(24)]),
    Array.from({ length: 4 }, () => PASSWORD_GENERATOR_ALPHABET.upper[rand(23)]),
    Array.from({ length: 4 }, () => PASSWORD_GENERATOR_ALPHABET.digit[rand(8)]),
    Array.from({ length: 3 }, () => PASSWORD_GENERATOR_ALPHABET.special[rand(3)]),
  ].flat();
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const j = rand(i + 1);
    [parts[i], parts[j]] = [parts[j], parts[i]];
  }
  return parts.join("");
}

export default function AdminUsersPage() {
  const { t } = useTranslation("settings");
  const { push } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);
  const [deactivateTarget, setDeactivateTarget] = useState<AdminUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);
  const [deleteConfirmEmail, setDeleteConfirmEmail] = useState("");
  const [deletePassword, setDeletePassword] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(search.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const users = useQuery({
    queryKey: ["admin-users", debounced, page],
    queryFn: () => adminApi.adminUsers({ q: debounced || undefined, page, page_size: PAGE_SIZE }),
    placeholderData: (prev) => prev,
  });

  const setActive = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      adminApi.updateAdminUser(id, { active }),
    onSuccess: (_user, vars) => {
      push(
        "success",
        vars.active ? t("adminUsers.toasts.activated") : t("adminUsers.toasts.deactivated"),
      );
      setDeactivateTarget(null);
      void qc.invalidateQueries({ queryKey: ["admin-users"] });
    },
    onError: (error) =>
      push(
        "error",
        t("adminUsers.toasts.updateFailed"),
        error instanceof Error ? error.message : undefined,
      ),
  });

  const closeDeleteDialog = (open: boolean) => {
    if (!open) {
      setDeleteTarget(null);
      setDeleteConfirmEmail("");
      setDeletePassword("");
    }
  };

  const hardDelete = useMutation({
    mutationFn: () =>
      adminApi.deleteAdminUser(deleteTarget!.id, deleteConfirmEmail.trim(), deletePassword),
    onSuccess: () => {
      push("success", t("adminUsers.toasts.deleted"));
      closeDeleteDialog(false);
      void qc.invalidateQueries({ queryKey: ["admin-users"] });
    },
    onError: (error) => {
      const message =
        error instanceof ApiError
          ? error.problem.errors?.[0]?.message ?? error.message
          : t("adminUsers.errors.delete");
      push("error", t("adminUsers.toasts.deleteRefused"), message);
    },
  });

  const items = users.data?.items ?? [];
  const total = users.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rangeFrom = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeTo = Math.min(total, (page - 1) * PAGE_SIZE + items.length);
  const emptyFiltered = debounced.length > 0 && items.length === 0;
  const emptyAll = !debounced && items.length === 0 && !users.isLoading && !users.isError;

  const trimmedDeleteEmail = deleteConfirmEmail.trim();
  const isHardDeleteIntent = Boolean(trimmedDeleteEmail && deletePassword);
  const hasEmailMismatch =
    Boolean(deleteTarget) &&
    trimmedDeleteEmail.length > 0 &&
    trimmedDeleteEmail.toLowerCase() !== deleteTarget!.email.toLowerCase();

  return (
    <div className="space-y-5" data-testid="admin-users-page">
      <SettingsSectionHeader
        id="users-heading"
        title={t("adminUsers.title")}
        description={t("adminUsers.subtitle")}
        icon={<Users />}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <SettingsStatusBadge tone="neutral">{t("page.ownerOnly")}</SettingsStatusBadge>
            {users.data ? (
              <SettingsStatusBadge tone="info">
                {t("adminUsers.totalCount", { count: total })}
              </SettingsStatusBadge>
            ) : null}
          </div>
        }
        actions={
          <Button size="sm" onClick={() => setCreateOpen(true)} data-testid="admin-create-user">
            <UserPlus className="h-3.5 w-3.5" aria-hidden />
            {t("adminUsers.createUser")}
          </Button>
        }
      />

      <SettingsGroup>
        {/* Search & status toolbar */}
        <div className="flex flex-col gap-2.5 border-b border-border/70 bg-muted/20 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="relative w-full sm:max-w-sm">
            <Search
              className="pointer-events-none absolute start-2.5 top-2 h-4 w-4 text-muted-foreground"
              aria-hidden
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && search) setSearch("");
              }}
              placeholder={t("adminUsers.searchPlaceholder")}
              dir="auto"
              aria-label={t("adminUsers.searchAria")}
              className="pe-8 ps-8"
              data-testid="admin-users-search"
            />
            {users.isFetching && !users.isLoading ? (
              <Loader2
                className="pointer-events-none absolute end-2.5 top-2 h-4 w-4 animate-spin text-muted-foreground"
                aria-hidden
              />
            ) : search ? (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label={t("adminUsers.clearSearch")}
                className="absolute end-1.5 top-1 flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : null}
          </div>

          {total > 0 ? (
            <p className="shrink-0 text-2xs tabular-nums text-muted-foreground">
              {t("adminUsers.showingRange", {
                from: rangeFrom,
                to: rangeTo,
                total,
              })}
            </p>
          ) : null}
        </div>

        {/* Table body / states */}
        {users.isLoading ? (
          <div className="divide-y divide-border/70" aria-busy="true">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-8 w-8 rounded-full" />
                  <div className="space-y-1.5">
                    <Skeleton className="h-3.5 w-32" />
                    <Skeleton className="h-3 w-44" />
                  </div>
                </div>
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
            ))}
          </div>
        ) : users.isError ? (
          <EmptyState
            icon={<UserPlus className="h-6 w-6" />}
            title={t("adminUsers.errors.load")}
            description={t("adminUsers.errors.loadHint")}
            action={
              <Button variant="outline" size="sm" onClick={() => void users.refetch()}>
                {t("actions.retry")}
              </Button>
            }
          />
        ) : emptyFiltered ? (
          <EmptyState
            icon={<Search className="h-6 w-6" />}
            title={t("adminUsers.noMatch")}
            description={t("adminUsers.noMatchHint")}
            action={
              <Button variant="outline" size="sm" onClick={() => setSearch("")}>
                {t("adminUsers.clearSearch")}
              </Button>
            }
          />
        ) : emptyAll ? (
          <EmptyState
            icon={<Users className="h-6 w-6" />}
            title={t("adminUsers.emptyTitle")}
            description={t("adminUsers.emptyHint")}
            action={
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <UserPlus className="h-3.5 w-3.5" aria-hidden />
                {t("adminUsers.createUser")}
              </Button>
            }
          />
        ) : (
          <div className="overflow-x-auto" data-testid="admin-users-table">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-border/70 bg-muted/30 text-start">
                  <th
                    scope="col"
                    className="px-4 py-2.5 text-start text-2xs font-medium uppercase tracking-wide text-muted-foreground sm:ps-5"
                  >
                    {t("adminUsers.columns.user")}
                  </th>
                  <th
                    scope="col"
                    className="hidden px-3 py-2.5 text-start text-2xs font-medium uppercase tracking-wide text-muted-foreground sm:table-cell"
                  >
                    {t("adminUsers.columns.email")}
                  </th>
                  <th
                    scope="col"
                    className="px-3 py-2.5 text-start text-2xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {t("adminUsers.columns.teams")}
                  </th>
                  <th
                    scope="col"
                    className="px-3 py-2.5 text-start text-2xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {t("adminUsers.columns.status")}
                  </th>
                  <th
                    scope="col"
                    className="hidden px-3 py-2.5 text-start text-2xs font-medium uppercase tracking-wide text-muted-foreground md:table-cell"
                  >
                    {t("adminUsers.columns.created")}
                  </th>
                  <th
                    scope="col"
                    className="relative px-4 py-2.5 text-end text-2xs font-medium uppercase tracking-wide text-muted-foreground sm:pe-5"
                  >
                    <span className="sr-only">{t("adminUsers.actionsColumn")}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {items.map((u) => (
                  <tr
                    key={u.id}
                    className="transition-colors hover:bg-accent/35"
                  >
                    {/* User identity */}
                    <td className="px-4 py-3 sm:ps-5">
                      <div className="flex items-center gap-2.5">
                        <Avatar
                          name={u.display_name}
                          size="md"
                          src={api.userAvatarUrl(u.id)}
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-medium text-foreground">
                              {u.display_name}
                            </span>
                            {u.instance_role === "owner" ? (
                              <SettingsStatusBadge tone="info">
                                {t("adminUsers.ownerBadge")}
                              </SettingsStatusBadge>
                            ) : null}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 text-2xs text-muted-foreground">
                            {u.username ? (
                              <span dir="ltr" className="font-mono">
                                @{u.username}
                              </span>
                            ) : null}
                            <span
                              dir="ltr"
                              className="truncate font-mono sm:hidden"
                              title={u.email}
                            >
                              {u.email}
                            </span>
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Email (tablet/desktop column) */}
                    <td className="hidden max-w-[15rem] px-3 py-3 sm:table-cell">
                      <span
                        dir="ltr"
                        className="block truncate font-mono text-xs text-muted-foreground"
                        title={u.email}
                      >
                        {u.email}
                      </span>
                    </td>

                    {/* Teams (compact pills with +N disclosure) */}
                    <td className="px-3 py-3">
                      <UserTeamsCell teams={u.teams} />
                    </td>

                    {/* Status */}
                    <td className="px-3 py-3 whitespace-nowrap">
                      <SettingsStatusBadge
                        tone={u.active ? "success" : "danger"}
                        data-testid={`user-status-${u.id}`}
                      >
                        {u.active ? t("adminUsers.active") : t("adminUsers.deactivated")}
                      </SettingsStatusBadge>
                    </td>

                    {/* Created */}
                    <td className="hidden whitespace-nowrap px-3 py-3 text-2xs text-muted-foreground md:table-cell">
                      <Timestamp value={u.created_at} />
                    </td>

                    {/* Actions */}
                    <td className="px-4 py-3 sm:pe-5">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={setActive.isPending}
                          title={
                            u.active
                              ? t("adminUsers.deactivateAria", { name: u.display_name })
                              : t("adminUsers.activateAria", { name: u.display_name })
                          }
                          aria-label={
                            u.active
                              ? t("adminUsers.deactivateAria", { name: u.display_name })
                              : t("adminUsers.activateAria", { name: u.display_name })
                          }
                          onClick={() => {
                            if (u.active) setDeactivateTarget(u);
                            else setActive.mutate({ id: u.id, active: true });
                          }}
                          data-testid={`user-toggle-${u.id}`}
                        >
                          {u.active ? (
                            <ShieldOff className="text-muted-foreground" />
                          ) : (
                            <ShieldCheck className="text-success" />
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          title={t("adminUsers.deleteAria", { name: u.display_name })}
                          aria-label={t("adminUsers.deleteAria", { name: u.display_name })}
                          onClick={() => setDeleteTarget(u)}
                          data-testid={`user-delete-${u.id}`}
                          className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination footer when results span multiple pages */}
        {totalPages > 1 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 bg-muted/20 px-4 py-2.5 sm:px-5">
            <span className="text-2xs tabular-nums text-muted-foreground">
              {t("adminUsers.pageOf", { page, total: totalPages })}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page <= 1 || users.isFetching}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden />
                {t("adminUsers.previousPage")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page >= totalPages || users.isFetching}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                {t("adminUsers.nextPage")}
                <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden />
              </Button>
            </div>
          </div>
        ) : null}
      </SettingsGroup>

      <CreateUserDialog open={createOpen} onOpenChange={setCreateOpen} />

      {/* Confirmation before deactivating an active account */}
      <ConfirmDialog
        open={deactivateTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeactivateTarget(null);
        }}
        title={t("adminUsers.deactivateConfirmTitle", {
          name: deactivateTarget?.display_name ?? t("adminUsers.thisAccount"),
        })}
        description={t("adminUsers.deactivateConfirmDesc", {
          name: deactivateTarget?.display_name ?? t("adminUsers.thisAccount"),
        })}
        confirmLabel={t("adminUsers.deactivate")}
        cancelLabel={t("actions.cancel")}
        pending={setActive.isPending}
        onConfirm={() => {
          if (deactivateTarget) {
            setActive.mutate({ id: deactivateTarget.id, active: false });
          }
        }}
      />

      {/* Delete / Soft-deactivate dialog */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={closeDeleteDialog}
        title={t("adminUsers.deleteConfirm.title", {
          name: deleteTarget?.display_name ?? t("adminUsers.thisAccount"),
        })}
        description={t("adminUsers.deleteConfirm.description")}
        confirmLabel={
          isHardDeleteIntent ? t("adminUsers.hardDelete") : t("adminUsers.deactivate")
        }
        cancelLabel={t("actions.cancel")}
        pending={hardDelete.isPending || setActive.isPending}
        onConfirm={() => {
          if (isHardDeleteIntent) {
            hardDelete.mutate();
            return;
          }
          if (deleteTarget) {
            setActive.mutate(
              { id: deleteTarget.id, active: false },
              {
                onSuccess: () => {
                  closeDeleteDialog(false);
                },
              },
            );
          }
        }}
      >
        {deleteTarget ? (
          <div className="space-y-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="delete-confirm-email">{t("adminUsers.typeEmail")}</Label>
              <Input
                id="delete-confirm-email"
                dir="ltr"
                value={deleteConfirmEmail}
                onChange={(e) => setDeleteConfirmEmail(e.target.value)}
                placeholder={deleteTarget.email}
                autoComplete="off"
                data-testid="delete-confirm-email"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="delete-confirm-password">{t("adminUsers.yourPassword")}</Label>
              <Input
                id="delete-confirm-password"
                type="password"
                dir="ltr"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                autoComplete="current-password"
                data-testid="delete-confirm-password"
              />
            </div>
            {hasEmailMismatch ? (
              <p className="flex items-center gap-1.5 text-2xs text-warning">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>{t("adminUsers.emailMismatchHint", { email: deleteTarget.email })}</span>
              </p>
            ) : (
              <p className="text-2xs text-muted-foreground">
                {t("adminUsers.deactivateHint")}
              </p>
            )}
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

function UserTeamsCell({ teams }: { teams: AdminUser["teams"] }) {
  const { t } = useTranslation("settings");
  if (teams.length === 0) {
    return <span className="text-2xs text-muted-foreground">{t("adminUsers.noTeams")}</span>;
  }

  const visible = teams.slice(0, 2);
  const overflow = teams.slice(2);

  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((team) => (
        <span
          key={team.id}
          className="inline-flex max-w-[9rem] items-center truncate rounded-full border border-border/80 bg-muted/50 px-2 py-px text-2xs text-foreground/80"
          title={team.name}
        >
          {team.name}
        </span>
      ))}
      {overflow.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="inline-flex items-center rounded-full border border-border bg-background px-2 py-px text-2xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("adminUsers.moreTeams", { count: overflow.length })}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52 p-2">
            <DropdownMenuLabel className="px-1.5 pb-1.5 text-2xs">
              {t("adminUsers.allTeamsTitle")} ({formatNumber(teams.length)})
            </DropdownMenuLabel>
            <ul className="space-y-1 px-1">
              {teams.map((team) => (
                <li
                  key={team.id}
                  className="truncate rounded px-1.5 py-1 text-xs text-foreground"
                >
                  {team.name}
                </li>
              ))}
            </ul>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

function CreateUserDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { t } = useTranslation("settings");
  const { push } = useToast();
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [tempPassword, setTempPassword] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      setEmail("");
      setDisplayName("");
      setUsername("");
      setTempPassword(generateTemporaryPassword());
      setCopied(false);
      setError(null);
    }
  }, [open]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const create = useMutation({
    mutationFn: () =>
      adminApi.createAdminUser({
        email: email.trim(),
        display_name: displayName.trim(),
        username: username.trim() || undefined,
        temporary_password: tempPassword,
      }),
    onSuccess: (user) => {
      push("success", t("adminUsers.toasts.created"), user.email);
      void qc.invalidateQueries({ queryKey: ["admin-users"] });
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.problem.errors) {
        setError(err.problem.errors.map((e) => `${e.field}: ${e.message}`).join(" · "));
      } else {
        setError(err instanceof Error ? err.message : t("adminUsers.errors.create"));
      }
    },
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !displayName.trim()) {
      setError(t("adminUsers.errors.required"));
      return;
    }
    setError(null);
    create.mutate();
  };

  const copyPassword = async () => {
    if (!tempPassword || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(tempPassword);
      setCopied(true);
      push("success", t("adminUsers.passwordCopied"));
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be blocked; text remains selectable in the input.
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("adminUsers.createDialog.title")}</DialogTitle>
          <DialogDescription>{t("adminUsers.createDialog.description")}</DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={submit} noValidate data-testid="create-user-form">
          <SettingsField
            id="new-user-email"
            label={t("adminUsers.createDialog.email")}
            badge={
              <span className="text-[10px] font-normal text-muted-foreground">
                {t("profile.required")}
              </span>
            }
          >
            <Input
              id="new-user-email"
              type="email"
              dir="ltr"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@company.com"
              autoFocus
              data-testid="new-user-email"
            />
          </SettingsField>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <SettingsField
              id="new-user-name"
              label={t("adminUsers.createDialog.displayName")}
              badge={
                <span className="text-[10px] font-normal text-muted-foreground">
                  {t("profile.required")}
                </span>
              }
            >
              <Input
                id="new-user-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                data-testid="new-user-name"
              />
            </SettingsField>

            <SettingsField
              id="new-user-username"
              label={t("adminUsers.createDialog.usernameOptional")}
            >
              <Input
                id="new-user-username"
                dir="ltr"
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase())}
                placeholder={t("adminUsers.createDialog.usernameHint")}
                className="font-mono"
                data-testid="new-user-username"
              />
            </SettingsField>
          </div>

          <SettingsField
            id="new-user-password"
            label={t("adminUsers.createDialog.tempPassword")}
            hint={t("adminUsers.createDialog.tempPasswordHint")}
          >
            <div className="flex flex-wrap gap-2 sm:flex-nowrap">
              <Input
                id="new-user-password"
                type="text"
                dir="ltr"
                value={tempPassword}
                onChange={(e) => setTempPassword(e.target.value)}
                autoComplete="off"
                className="min-w-0 flex-1 font-mono"
                data-testid="new-user-password"
              />
              <div className="flex shrink-0 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => void copyPassword()}
                  title={t("adminUsers.copyPassword")}
                  aria-label={t("adminUsers.copyPassword")}
                >
                  {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setTempPassword(generateTemporaryPassword())}
                  data-testid="generate-password"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                  {t("adminUsers.createDialog.generate")}
                </Button>
              </div>
            </div>
            {tempPassword ? (
              <div className="pt-1">
                <PasswordStrengthMeter password={tempPassword} />
              </div>
            ) : null}
          </SettingsField>

          {error ? (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
              <span>{error}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("actions.cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending} data-testid="create-user-submit">
              {create.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  {t("adminUsers.creating")}
                </>
              ) : (
                t("adminUsers.createUser")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

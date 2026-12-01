import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  AtSign,
  BarChart3,
  Bell,
  Camera,
  Check,
  Clock,
  Globe,
  Loader2,
  Mail,
  Trash2,
  Upload,
  UserRound,
} from "lucide-react";
import {
  api,
  ApiError,
  type NotificationPrefs,
  type User,
} from "@/api/client";
import {
  useMySummary,
  useUpdateNotificationPrefs,
  useUpdateProfile,
} from "@/api/hooks";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/badge";
import {
  browserTimezone,
  TIMEZONE_NONE,
  TimezoneSelect,
  timezoneValue,
} from "@/components/app/TimezoneSelect";
import {
  SettingsField,
  SettingsGroup,
  SettingsSaveBar,
  SettingsSectionHeader,
} from "@/components/settings/SettingsPrimitives";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth";
import { AvatarError, fileToAvatarDataUrl } from "@/lib/avatar";
import {
  cn,
  formatInstant,
  formatNumber,
  statusKey,
  TASK_STATUSES,
  type TaskStatus,
} from "@/lib/utils";

/** The six notification events a user can toggle (contract vocabulary). */
const PREF_EVENTS: { key: keyof NotificationPrefs; labelKey: string; hintKey: string }[] = [
  { key: "task_assigned", labelKey: "prefs.task_assigned.label", hintKey: "prefs.task_assigned.hint" },
  { key: "comment_mention", labelKey: "prefs.comment_mention.label", hintKey: "prefs.comment_mention.hint" },
  { key: "task_submitted", labelKey: "prefs.task_submitted.label", hintKey: "prefs.task_submitted.hint" },
  { key: "task_accepted", labelKey: "prefs.task_accepted.label", hintKey: "prefs.task_accepted.hint" },
  { key: "task_rejected", labelKey: "prefs.task_rejected.label", hintKey: "prefs.task_rejected.hint" },
  { key: "task_status_changed", labelKey: "prefs.task_status_changed.label", hintKey: "prefs.task_status_changed.hint" },
];

/** Contract default: every event enabled (pre-Phase-9 behavior). */
const DEFAULT_PREFS: NotificationPrefs = {
  task_assigned: true,
  comment_mention: true,
  task_submitted: true,
  task_accepted: true,
  task_rejected: true,
  task_status_changed: true,
};

const STATUS_DOT_CLASSES: Record<TaskStatus, string> = {
  backlog: "bg-status-backlog",
  todo: "bg-status-todo",
  in_progress: "bg-status-in-progress",
  resolved: "bg-status-resolved",
  in_review: "bg-status-in-review",
  closed: "bg-status-closed",
};

function fieldError(error: unknown, field: string): string | undefined {
  if (error instanceof ApiError) {
    const messages = error.fieldMessages();
    if (messages[field]) return messages[field];
  }
  return undefined;
}

export function AccountPage() {
  const { t } = useTranslation("settings");
  const { user } = useAuth();

  return (
    <div className="space-y-6">
      <SettingsSectionHeader
        id="account-heading"
        title={t("profile.title")}
        description={t("profile.subtitle")}
        icon={<UserRound />}
      />

      {user ? <WorkIdentitySection user={user} /> : null}

      {user ? (
        <NotificationPrefsSection
          prefs={user.notification_prefs ?? DEFAULT_PREFS}
        />
      ) : null}

      <MyWorkSummarySection />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Work identity, avatar, regional preferences & capacity
// ---------------------------------------------------------------------------

function WorkIdentitySection({ user }: { user: User }) {
  const { t } = useTranslation("settings");
  const { push } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);

  const [displayName, setDisplayName] = useState(user.display_name);
  const [username, setUsername] = useState(user.username ?? "");
  const [bio, setBio] = useState(user.bio ?? "");
  const [timezone, setTimezone] = useState(user.timezone ?? TIMEZONE_NONE);
  const [capacity, setCapacity] = useState(String(user.capacity_limit ?? 10));
  const [localError, setLocalError] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [avatarAction, setAvatarAction] = useState<"upload" | "remove" | null>(null);
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);

  // Sync local form state when the server user record updates externally.
  useEffect(() => {
    setDisplayName(user.display_name);
    setUsername(user.username ?? "");
    setBio(user.bio ?? "");
    setTimezone(user.timezone ?? TIMEZONE_NONE);
    setCapacity(String(user.capacity_limit ?? 10));
  }, [user.display_name, user.username, user.bio, user.timezone, user.capacity_limit]);

  const update = useUpdateProfile();
  const detectedTz = useMemo(() => browserTimezone(), []);

  const isDirty =
    displayName !== user.display_name ||
    username !== (user.username ?? "") ||
    bio !== (user.bio ?? "") ||
    timezone !== (user.timezone ?? TIMEZONE_NONE) ||
    capacity !== String(user.capacity_limit ?? 10);

  const discardChanges = () => {
    setDisplayName(user.display_name);
    setUsername(user.username ?? "");
    setBio(user.bio ?? "");
    setTimezone(user.timezone ?? TIMEZONE_NONE);
    setCapacity(String(user.capacity_limit ?? 10));
    setLocalError(null);
    update.reset();
  };

  const save = () => {
    setLocalError(null);
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setLocalError(t("profile.errors.displayNameRequired"));
      return;
    }
    const usernameTrimmed = username.trim();
    if (usernameTrimmed && !/^[a-z0-9_]{3,32}$/.test(usernameTrimmed)) {
      setLocalError(t("profile.errors.usernameFormat"));
      return;
    }
    if (bio.length > 200) {
      setLocalError(t("profile.errors.bioTooLong"));
      return;
    }
    const parsedCapacity = Number(capacity);
    if (!Number.isInteger(parsedCapacity) || parsedCapacity < 1 || parsedCapacity > 100) {
      setLocalError(t("profile.errors.capacityRange"));
      return;
    }
    update.mutate(
      {
        display_name: trimmedName,
        username: usernameTrimmed || null,
        bio: bio.trim() || null,
        timezone: timezoneValue(timezone),
        capacity_limit: parsedCapacity,
      },
      {
        onSuccess: () => push("success", t("profile.saved")),
        onError: (error) => {
          const message =
            error instanceof ApiError ? error.message : t("profile.errors.save");
          setLocalError(message);
        },
      },
    );
  };

  const onPickFile = async (file: File | undefined) => {
    if (!file) return;
    setAvatarError(null);
    setAvatarAction("upload");
    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      update.mutate(
        { avatar: dataUrl },
        {
          onSuccess: () => {
            push("success", t("profile.avatar.updated"));
            setAvatarAction(null);
          },
          onError: (error) => {
            setAvatarError(
              error instanceof ApiError ? error.message : t("avatar.errors.upload"),
            );
            setAvatarAction(null);
          },
        },
      );
    } catch (error) {
      setAvatarError(error instanceof AvatarError ? error.message : t("avatar.errors.read"));
      setAvatarAction(null);
    }
  };

  const confirmRemoveAvatar = () => {
    setAvatarError(null);
    setAvatarAction("remove");
    update.mutate(
      { avatar: null },
      {
        onSuccess: () => {
          push("success", t("profile.avatar.removed"));
          setRemoveConfirmOpen(false);
          setAvatarAction(null);
        },
        onError: (error) => {
          setAvatarError(
            error instanceof ApiError ? error.message : t("avatar.errors.remove"),
          );
          setRemoveConfirmOpen(false);
          setAvatarAction(null);
        },
      },
    );
  };

  const displayNameError = fieldError(update.error, "display_name");
  const usernameError = fieldError(update.error, "username");
  const bioError = fieldError(update.error, "bio");
  const timezoneError = fieldError(update.error, "timezone");
  const capacityError = fieldError(update.error, "capacity_limit");

  const effectiveTimezone = timezone === TIMEZONE_NONE ? undefined : timezone;
  const timezonePreview = useMemo(
    () => formatInstant(Date.now(), effectiveTimezone),
    [effectiveTimezone],
  );

  const profileSaving = update.isPending && avatarAction === null;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      noValidate
      data-testid="profile-identity-form"
      aria-label={t("profile.workIdentity")}
    >
      <SettingsGroup
        title={t("profile.workIdentity")}
        description={t("profile.identityDesc")}
        footer={
          <SettingsSaveBar
            dirty={isDirty}
            pending={profileSaving}
            disabled={!displayName.trim()}
            saveLabel={t("profile.save")}
            savingLabel={t("actions.saving")}
            discardLabel={t("profile.discard")}
            dirtyMessage={t("profile.unsavedChanges")}
            cleanMessage={t("profile.savedStatus")}
            onDiscard={discardChanges}
            saveTestId="profile-save"
          />
        }
      >
        {/* Compact Avatar strip */}
        <div className="flex flex-col gap-3 border-b border-border/70 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="flex items-center gap-3.5">
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={avatarAction !== null}
              aria-label={t("profile.avatar.change")}
              className="group relative shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <Avatar
                name={user.display_name}
                size="md"
                className="h-14 w-14 rounded-full text-base ring-1 ring-border/80"
                src={api.userAvatarUrl(user.id)}
              />
              <span
                className={cn(
                  "absolute inset-0 flex items-center justify-center rounded-full bg-black/50 text-white transition-opacity duration-150",
                  avatarAction !== null ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
                )}
                aria-hidden
              >
                {avatarAction !== null ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Camera className="h-4 w-4" />
                )}
              </span>
            </button>
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-medium text-foreground">{t("profile.avatar.title")}</p>
              <p className="text-2xs leading-relaxed text-muted-foreground">
                {t("profile.avatar.hint")}
              </p>
              {avatarError ? (
                <p className="flex items-center gap-1 text-2xs text-destructive" role="alert">
                  <AlertCircle className="h-3 w-3 shrink-0" aria-hidden />
                  <span>{avatarError}</span>
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <input
              id="avatar-upload"
              ref={fileInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => {
                void onPickFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={avatarAction !== null}
              onClick={() => fileInput.current?.click()}
              data-testid="avatar-pick"
            >
              {avatarAction === "upload" ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  {t("profile.avatar.uploading")}
                </>
              ) : (
                <>
                  <Upload className="h-3.5 w-3.5" aria-hidden />
                  {t("actions.upload")}
                </>
              )}
            </Button>
            {user.id ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-destructive"
                disabled={avatarAction !== null || update.isPending}
                onClick={() => setRemoveConfirmOpen(true)}
                data-testid="avatar-remove"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                {t("actions.remove")}
              </Button>
            ) : null}
          </div>
        </div>

        {/* Core Identity fields */}
        <div className="space-y-4 px-4 py-4 sm:px-5 sm:py-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <SettingsField
              id="display-name"
              label={t("profile.displayName")}
              badge={
                <span className="text-[10px] font-normal text-muted-foreground">
                  {t("profile.required")}
                </span>
              }
              error={displayNameError}
            >
              <Input
                id="display-name"
                dir="auto"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                aria-invalid={Boolean(displayNameError)}
              />
            </SettingsField>

            <SettingsField
              id="username"
              label={t("profile.username")}
              badge={
                <span className="text-[10px] font-normal text-muted-foreground">
                  {t("profile.optional")}
                </span>
              }
              hint={t("profile.usernameHint")}
              error={usernameError}
            >
              <div className="relative" dir="ltr">
                <AtSign
                  className="pointer-events-none absolute start-2.5 top-2 h-4 w-4 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  id="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase())}
                  placeholder="ada_lovelace"
                  className="ps-8 font-mono"
                  aria-invalid={Boolean(usernameError)}
                  data-testid="username-input"
                />
              </div>
            </SettingsField>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <SettingsField
              id="profile-email-readonly"
              label={t("profile.email")}
              hint={t("profile.emailHint")}
            >
              <div className="relative" dir="ltr">
                <Mail
                  className="pointer-events-none absolute start-2.5 top-2 h-4 w-4 text-muted-foreground/70"
                  aria-hidden
                />
                <Input
                  id="profile-email-readonly"
                  value={user.email}
                  readOnly
                  disabled
                  className="bg-muted/40 ps-8 text-muted-foreground"
                />
              </div>
            </SettingsField>
          </div>

          <SettingsField
            id="bio"
            label={t("profile.bio")}
            badge={
              <span className="text-[10px] font-normal text-muted-foreground">
                {t("profile.optional")}
              </span>
            }
            meta={
              <span
                className={cn(
                  bio.length > 200
                    ? "font-medium text-destructive"
                    : bio.length >= 180
                      ? "text-warning"
                      : "text-muted-foreground",
                )}
              >
                {formatNumber(bio.length)}/{formatNumber(200)}
              </span>
            }
            hint={t("profile.bioDesc")}
            error={bioError}
            className="max-w-xl"
          >
            <Textarea
              id="bio"
              dir="auto"
              value={bio}
              maxLength={200}
              rows={2}
              onChange={(e) => setBio(e.target.value)}
              aria-invalid={Boolean(bioError)}
              data-testid="bio-input"
            />
          </SettingsField>
        </div>

        {/* Regional & Capacity sub-section */}
        <div className="border-t border-border/70 px-4 py-4 sm:px-5 sm:py-5">
          <div className="mb-4 space-y-0.5">
            <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Globe className="h-3.5 w-3.5" aria-hidden />
              {t("profile.regionalTitle")}
            </h4>
            <p className="text-xs text-muted-foreground">{t("profile.regionalDesc")}</p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_13rem]">
            <SettingsField
              id="timezone"
              label={t("profile.timezone")}
              hint={
                <span className="flex flex-col gap-1">
                  <span>{t("profile.timezoneHint")}</span>
                  <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs">
                    <span className="inline-flex items-center gap-1 text-foreground/80">
                      <Clock className="h-3 w-3 text-muted-foreground" aria-hidden />
                      {t("profile.timezonePreview", { time: timezonePreview })}
                    </span>
                    {detectedTz && detectedTz !== timezone ? (
                      <button
                        type="button"
                        onClick={() => setTimezone(detectedTz)}
                        className="font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                      >
                        {t("profile.timezoneDetect", { zone: detectedTz })}
                      </button>
                    ) : null}
                  </span>
                </span>
              }
              error={timezoneError}
            >
              <TimezoneSelect
                id="timezone"
                value={timezone}
                onChange={setTimezone}
                ariaInvalid={Boolean(timezoneError)}
              />
            </SettingsField>

            <SettingsField
              id="capacity-limit"
              label={t("profile.capacity")}
              hint={t("profile.capacityHint")}
              error={capacityError}
            >
              <div className="flex items-center gap-2">
                <Input
                  id="capacity-limit"
                  type="number"
                  min={1}
                  max={100}
                  value={capacity}
                  onChange={(e) => setCapacity(e.target.value)}
                  className="w-24 tabular-nums"
                  aria-invalid={Boolean(capacityError)}
                  data-testid="capacity-input"
                />
                <span className="text-xs text-muted-foreground">{t("profile.capacityUnit")}</span>
              </div>
            </SettingsField>
          </div>

          {localError ? (
            <div
              className="mt-4 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
              <span>{localError}</span>
            </div>
          ) : null}
        </div>
      </SettingsGroup>

      <ConfirmDialog
        open={removeConfirmOpen}
        onOpenChange={setRemoveConfirmOpen}
        title={t("profile.avatar.removeConfirmTitle")}
        description={t("profile.avatar.removeConfirmDesc")}
        confirmLabel={t("actions.remove")}
        cancelLabel={t("actions.cancel")}
        pending={avatarAction === "remove"}
        onConfirm={confirmRemoveAvatar}
      />
    </form>
  );
}

// ---------------------------------------------------------------------------
// Notification preferences
// ---------------------------------------------------------------------------

function NotificationPrefsSection({ prefs }: { prefs: NotificationPrefs }) {
  const { t } = useTranslation("settings");
  const { push } = useToast();
  const update = useUpdateNotificationPrefs();
  // Optimistic local state; the mutation is debounced (§6.4) so rapid
  // toggling collapses into one request. On failure the override is dropped,
  // which visually reverts the toggle to the server state.
  const [overrides, setOverrides] = useState<Partial<Record<keyof NotificationPrefs, boolean>>>({});
  const pendingOverridesRef = useRef<Partial<Record<keyof NotificationPrefs, boolean>>>({});
  const [savedFlash, setSavedFlash] = useState(false);
  const timer = useRef<number | null>(null);
  const flashTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
      if (flashTimer.current) window.clearTimeout(flashTimer.current);
    },
    [],
  );

  const toggle = (key: keyof NotificationPrefs) => {
    const current = pendingOverridesRef.current[key] ?? prefs[key];
    const next = !current;
    const nextOverrides = { ...pendingOverridesRef.current, [key]: next };
    pendingOverridesRef.current = nextOverrides;
    setOverrides(nextOverrides);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const payload = { ...prefs, ...pendingOverridesRef.current };
      update.mutate(payload, {
        onSuccess: () => {
          pendingOverridesRef.current = {};
          setOverrides({});
          setSavedFlash(true);
          if (flashTimer.current) window.clearTimeout(flashTimer.current);
          flashTimer.current = window.setTimeout(() => setSavedFlash(false), 1800);
        },
        onError: (error) => {
          const reverted = { ...pendingOverridesRef.current };
          delete reverted[key];
          pendingOverridesRef.current = reverted;
          setOverrides(reverted);
          push(
            "error",
            t("prefs.errors.save"),
            error instanceof ApiError ? error.message : undefined,
          );
        },
      });
    }, 300);
  };

  const resolved = (key: keyof NotificationPrefs) => overrides[key] ?? prefs[key];

  return (
    <SettingsGroup
      title={t("prefs.title")}
      description={t("prefs.subtitle")}
      icon={<Bell />}
      aria-label={t("prefs.title")}
      action={
        <span
          className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success transition-opacity duration-150"
          data-testid="prefs-saved"
          style={{ opacity: savedFlash ? 1 : 0 }}
          aria-live="polite"
        >
          <Check className="h-3 w-3" aria-hidden />
          {t("prefs.saved")}
        </span>
      }
    >
      <ul className="divide-y divide-border/70" data-testid="notification-prefs">
        {PREF_EVENTS.map(({ key, labelKey, hintKey }) => {
          const checked = resolved(key);
          return (
            <li
              key={key}
              className="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-muted/20 sm:px-5"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">{t(labelKey)}</p>
                <p className="text-xs text-muted-foreground">{t(hintKey)}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={checked}
                aria-label={t(labelKey)}
                disabled={update.isPending}
                onClick={() => toggle(key)}
                data-testid={`pref-${key.replaceAll("_", "-")}`}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors duration-150",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  "disabled:cursor-not-allowed disabled:opacity-50",
                  checked ? "bg-primary" : "bg-input",
                )}
              >
                <span
                  className={cn(
                    "pointer-events-none block h-4 w-4 rounded-full bg-background shadow-sm transition-transform duration-150",
                    checked
                      ? "translate-x-4 rtl:-translate-x-4"
                      : "translate-x-0.5 rtl:-translate-x-0.5",
                  )}
                />
              </button>
            </li>
          );
        })}
      </ul>
    </SettingsGroup>
  );
}

// ---------------------------------------------------------------------------
// My Work Summary
// ---------------------------------------------------------------------------

function MyWorkSummarySection() {
  const { t } = useTranslation(["settings", "tasks"]);
  const summary = useMySummary();

  const byStatus = summary.data?.by_status;
  const overdue = summary.data?.overdue;
  const mentions = summary.data?.unread_mentions_7d;

  return (
    <SettingsGroup
      title={t("settings:summary.title")}
      description={t("settings:summary.subtitle")}
      icon={<BarChart3 />}
      aria-label={t("settings:summary.aria")}
    >
      <div className="p-4 sm:p-5">
        {summary.isError ? (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive"
            role="alert"
          >
            <span>{t("settings:summary.errors.load")}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void summary.refetch()}
            >
              {t("settings:actions.retry")}
            </Button>
          </div>
        ) : summary.isLoading ? (
          <div className="space-y-3" aria-busy="true">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
              {TASK_STATUSES.map((s) => (
                <Skeleton key={s} className="h-16 w-full rounded-md" />
              ))}
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <Skeleton className="h-12 w-full rounded-md" />
              <Skeleton className="h-12 w-full rounded-md" />
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div
              className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6"
              data-testid="my-work-summary"
            >
              {TASK_STATUSES.map((status) => {
                const count = byStatus?.[status];
                return (
                  <Link
                    key={status}
                    to={`/?status=${status}`}
                    data-testid={`summary-${status.replaceAll("_", "-")}`}
                    className="group flex flex-col justify-between gap-1.5 rounded-md border border-border/80 bg-background/60 px-3 py-2.5 transition-colors hover:border-primary/40 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground group-hover:text-foreground">
                      <span
                        className={cn("h-2 w-2 shrink-0 rounded-full", STATUS_DOT_CLASSES[status])}
                        aria-hidden
                      />
                      <span className="truncate">{t(statusKey(status))}</span>
                    </span>
                    <span className="text-lg font-semibold tabular-nums text-foreground">
                      {count !== undefined ? formatNumber(count) : "…"}
                    </span>
                  </Link>
                );
              })}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <Link
                to="/?overdue=1"
                data-testid="summary-overdue"
                className={cn(
                  "flex items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  overdue && overdue > 0
                    ? "border-destructive/35 bg-destructive/[0.04] hover:bg-destructive/[0.08]"
                    : "border-border/80 bg-background/60 hover:border-primary/40 hover:bg-accent/50",
                )}
              >
                <span className="text-xs font-medium text-foreground">
                  {t("settings:summary.overdue")}
                </span>
                <span
                  className={cn(
                    "text-base font-semibold tabular-nums",
                    overdue && overdue > 0 ? "text-destructive" : "text-foreground",
                  )}
                >
                  {overdue !== undefined ? formatNumber(overdue) : "…"}
                </span>
              </Link>

              <Link
                to="/?mentioned=1"
                data-testid="summary-mentions"
                className={cn(
                  "flex items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  mentions && mentions > 0
                    ? "border-primary/35 bg-primary/[0.05] hover:bg-primary/[0.09]"
                    : "border-border/80 bg-background/60 hover:border-primary/40 hover:bg-accent/50",
                )}
              >
                <span className="text-xs font-medium text-foreground">
                  {t("settings:summary.unreadMentions")}
                </span>
                <span
                  className={cn(
                    "text-base font-semibold tabular-nums",
                    mentions && mentions > 0 ? "text-primary" : "text-foreground",
                  )}
                >
                  {mentions !== undefined ? formatNumber(mentions) : "…"}
                </span>
              </Link>
            </div>
          </div>
        )}
      </div>
    </SettingsGroup>
  );
}

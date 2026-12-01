import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  Monitor,
  MonitorSmartphone,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { api, ApiError, type SessionInfo } from "@/api/client";
import { useRevokeSession, useSessions } from "@/api/hooks";
import { MfaSettings } from "@/components/app/MfaSettings";
import { PasswordStrengthMeter } from "@/components/settings/PasswordStrengthMeter";
import {
  SettingsField,
  SettingsGroup,
  SettingsSectionHeader,
  SettingsStatusBadge,
} from "@/components/settings/SettingsPrimitives";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { useAuth, useLogout } from "@/lib/auth";
import { timeAgo } from "@/lib/utils";

/** Best-effort device label and icon hint from a stored User-Agent string. */
function parseDevice(
  userAgent: string | null | undefined,
  unknownLabel: string,
  joiner: string,
): { label: string; mobile: boolean } {
  if (!userAgent) return { label: unknownLabel, mobile: false };
  const ua = userAgent;
  const mobile = /Android|iPhone|iPad|Mobile/.test(ua);
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad/.test(ua)
        ? "iOS"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : null;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Safari\//.test(ua)
            ? "Safari"
            : null;
  return {
    label: [browser, os].filter(Boolean).join(joiner) || unknownLabel,
    mobile,
  };
}

export function SecuritySettingsSection() {
  const { t } = useTranslation("settings");
  const { user } = useAuth();
  const mfaEnabled = Boolean(user?.mfa_enabled);

  return (
    <div className="space-y-6">
      <SettingsSectionHeader
        id="security-heading"
        title={t("sections.security")}
        description={t("security.subtitle")}
        icon={<Shield />}
        badge={
          mfaEnabled ? (
            <SettingsStatusBadge tone="success" icon={<ShieldCheck />}>
              {t("security.mfaEnabledBadge")}
            </SettingsStatusBadge>
          ) : (
            <SettingsStatusBadge tone="warning" icon={<ShieldAlert />}>
              {t("security.mfaRecommendedBadge")}
            </SettingsStatusBadge>
          )
        }
      />

      <MfaSettings enabled={mfaEnabled} />

      <SessionsSection />

      <ChangePasswordSection />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Active sessions
// ---------------------------------------------------------------------------

function SessionsSection() {
  const { t } = useTranslation("settings");
  const sessions = useSessions();
  const revoke = useRevokeSession();
  const logout = useLogout();
  const { push } = useToast();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmSignOutOpen, setConfirmSignOutOpen] = useState(false);

  const items = sessions.data?.items ?? [];

  const revokeOtherSession = (session: SessionInfo) => {
    setRevokingId(session.id);
    revoke.mutate(session.id, {
      onSuccess: () => {
        push("success", t("sessions.revoked"));
        setRevokingId(null);
      },
      onError: (error) => {
        push(
          "error",
          t("sessions.errors.revoke"),
          error instanceof ApiError ? error.message : undefined,
        );
        setRevokingId(null);
      },
    });
  };

  return (
    <>
      <SettingsGroup
        title={t("sessions.title")}
        description={t("sessions.subtitle")}
        icon={<MonitorSmartphone />}
        badge={
          sessions.data ? (
            <SettingsStatusBadge tone="neutral">
              {t("security.sessionsCount", { count: items.length })}
            </SettingsStatusBadge>
          ) : null
        }
      >
        {sessions.isLoading ? (
          <div className="space-y-3 p-4 sm:p-5" data-testid="sessions-loading" aria-busy="true">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              <span>{t("sessions.loading")}</span>
            </div>
            <Skeleton className="h-12 w-full rounded-md" />
            <Skeleton className="h-12 w-full rounded-md" />
          </div>
        ) : sessions.isError ? (
          <div className="p-4 sm:p-5">
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive"
              role="alert"
            >
              <span>{t("security.sessionsError")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void sessions.refetch()}
              >
                {t("actions.retry")}
              </Button>
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-border/70" data-testid="session-list">
            {items.length === 0 ? (
              <li className="px-4 py-4 text-xs text-muted-foreground sm:px-5">
                {t("sessions.empty")}
              </li>
            ) : null}
            {items.map((session) => {
              const device = parseDevice(
                session.user_agent,
                t("sessions.unknownDevice"),
                t("sessions.onJoiner"),
              );
              const DeviceIcon = device.mobile ? Smartphone : Monitor;
              const isRowPending = revokingId === session.id && revoke.isPending;

              return (
                <li
                  key={session.id}
                  className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-muted/20 sm:flex-row sm:items-center sm:justify-between sm:px-5"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <span
                      className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/40 text-muted-foreground"
                      aria-hidden
                    >
                      <DeviceIcon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium text-foreground">{device.label}</p>
                        {session.current ? (
                          <SettingsStatusBadge tone="info">
                            {t("sessions.thisDevice")}
                          </SettingsStatusBadge>
                        ) : null}
                      </div>
                      <p className="flex flex-wrap items-center gap-x-1.5 text-2xs text-muted-foreground">
                        <span>{t("sessions.lastSeen", { time: timeAgo(session.last_seen_at) })}</span>
                        {session.ip_address ? (
                          <>
                            <span aria-hidden>·</span>
                            <span dir="ltr" className="font-mono">
                              {session.ip_address}
                            </span>
                          </>
                        ) : null}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center justify-end">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isRowPending || (session.current && logout.isPending)}
                      onClick={() => {
                        if (session.current) setConfirmSignOutOpen(true);
                        else revokeOtherSession(session);
                      }}
                      data-testid={`revoke-session-${session.current ? "current" : "other"}`}
                      className={session.current ? "text-destructive hover:text-destructive" : undefined}
                    >
                      {isRowPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      ) : session.current ? (
                        <LogOut className="h-3.5 w-3.5" aria-hidden />
                      ) : null}
                      {session.current ? t("security.signOutDevice") : t("actions.revoke")}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsGroup>

      <ConfirmDialog
        open={confirmSignOutOpen}
        onOpenChange={setConfirmSignOutOpen}
        title={t("security.revokeCurrentConfirmTitle")}
        description={t("security.revokeCurrentConfirmDesc")}
        confirmLabel={t("security.signOutDevice")}
        cancelLabel={t("actions.cancel")}
        pending={logout.isPending}
        onConfirm={() => {
          setConfirmSignOutOpen(false);
          logout.mutate();
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Password management
// ---------------------------------------------------------------------------

function ChangePasswordSection() {
  const { t } = useTranslation("settings");
  const { push } = useToast();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const change = useMutation({
    mutationFn: () => api.changePassword(currentPassword, newPassword),
    onSuccess: () => {
      push("success", t("password.changedTitle"), t("password.changedBody"));
      setCurrentPassword("");
      setNewPassword("");
      setShowCurrent(false);
      setShowNew(false);
      setFormError(null);
    },
    onError: (err) =>
      setFormError(err instanceof ApiError ? err.message : t("password.errors.change")),
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setFormError(null);
        change.mutate();
      }}
      noValidate
      data-testid="change-password-form"
    >
      <SettingsGroup
        title={t("password.change")}
        description={t("password.changeHint")}
        icon={<KeyRound />}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-2xs text-muted-foreground">{t("password.rules")}</p>
            <Button
              type="submit"
              size="sm"
              disabled={!currentPassword || !newPassword || change.isPending}
              data-testid="change-password-submit"
            >
              {change.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  {t("actions.saving")}
                </>
              ) : (
                t("password.change")
              )}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 px-4 py-4 sm:px-5 sm:py-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <SettingsField id="current-password" label={t("password.current")}>
              <div className="relative" dir="ltr">
                <Input
                  id="current-password"
                  type={showCurrent ? "text" : "password"}
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="pe-9"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent((v) => !v)}
                  aria-label={showCurrent ? t("security.hidePassword") : t("security.showPassword")}
                  className="absolute end-1.5 top-1 flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {showCurrent ? <EyeOff className="h-3.5 w-3.5" aria-hidden /> : <Eye className="h-3.5 w-3.5" aria-hidden />}
                </button>
              </div>
            </SettingsField>

            <SettingsField id="new-password" label={t("password.new")}>
              <div className="relative" dir="ltr">
                <Input
                  id="new-password"
                  type={showNew ? "text" : "password"}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="pe-9"
                />
                <button
                  type="button"
                  onClick={() => setShowNew((v) => !v)}
                  aria-label={showNew ? t("security.hidePassword") : t("security.showPassword")}
                  className="absolute end-1.5 top-1 flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {showNew ? <EyeOff className="h-3.5 w-3.5" aria-hidden /> : <Eye className="h-3.5 w-3.5" aria-hidden />}
                </button>
              </div>
            </SettingsField>
          </div>

          {newPassword ? (
            <div className="max-w-lg rounded-md border border-border/70 bg-muted/25 px-3.5 py-2.5">
              <PasswordStrengthMeter password={newPassword} showChecklist />
            </div>
          ) : null}

          {formError ? (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
              <span>{formError}</span>
            </div>
          ) : null}
        </div>
      </SettingsGroup>
    </form>
  );
}

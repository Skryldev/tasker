import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  KeyRound,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  TriangleAlert,
} from "lucide-react";
import { api, ApiError } from "@/api/client";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Label } from "@/components/ui/input";
import {
  SettingsGroup,
  SettingsStatusBadge,
} from "@/components/settings/SettingsPrimitives";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

/**
 * Two-factor authentication control center.
 *
 * Security invariants preserved:
 * - The QR code is rendered locally from the provisioning URI — nothing leaves
 *   the browser.
 * - Recovery codes are shown exactly once and held strictly in component state
 *   (never persisted or logged).
 * - Re-authentication with the current password guards disable and regenerate,
 *   and dialog password state is wiped immediately on close.
 * - Imported only from lazy Settings chunks so `qrcode.react` never reaches
 *   the eager shell bundle.
 */

type SetupState = { uri: string; secret: string } | null;

function formatCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

export function MfaSettings({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation("settings");
  const { push } = useToast();
  const qc = useQueryClient();
  const [setup, setSetup] = useState<SetupState>(null);
  const [manualEntry, setManualEntry] = useState(false);
  const [secretCopied, setSecretCopied] = useState(false);
  const [codesCopied, setCodesCopied] = useState(false);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [password, setPassword] = useState("");
  const [disableOpen, setDisableOpen] = useState(false);
  const [regenOpen, setRegenOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const resetSetup = () => {
    setSetup(null);
    setManualEntry(false);
    setSecretCopied(false);
    setCode("");
    setFormError(null);
  };

  const closeDisableDialog = (nextOpen: boolean) => {
    setDisableOpen(nextOpen);
    if (!nextOpen) {
      setPassword("");
      setFormError(null);
    }
  };

  const closeRegenDialog = (nextOpen: boolean) => {
    setRegenOpen(nextOpen);
    if (!nextOpen) {
      setPassword("");
      setFormError(null);
    }
  };

  const startSetup = useMutation({
    mutationFn: () => api.mfaSetup(),
    onSuccess: (data) => {
      setSetup({ uri: data.uri, secret: data.secret });
      setFormError(null);
    },
    onError: (err) =>
      push("error", t("mfa.errors.start"), err instanceof ApiError ? err.message : undefined),
  });

  const enable = useMutation({
    mutationFn: () => api.mfaEnable(formatCode(code)),
    onSuccess: (data) => {
      setRecoveryCodes(data.recovery_codes);
      setAcknowledged(false);
      resetSetup();
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (err) =>
      setFormError(
        err instanceof ApiError && err.status === 401
          ? t("mfa.errors.invalidCode")
          : err.message,
      ),
  });

  const disable = useMutation({
    mutationFn: () => api.mfaDisable(password),
    onSuccess: () => {
      push("success", t("mfa.disabledToast"));
      closeDisableDialog(false);
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (err) =>
      setFormError(err instanceof ApiError ? err.message : t("mfa.errors.disable")),
  });

  const regenerate = useMutation({
    mutationFn: () => api.mfaRecoveryCodes(password),
    onSuccess: (data) => {
      setRecoveryCodes(data.recovery_codes);
      setAcknowledged(false);
      closeRegenDialog(false);
    },
    onError: (err) =>
      setFormError(err instanceof ApiError ? err.message : t("mfa.errors.regenerate")),
  });

  const copySecret = async () => {
    if (!setup?.secret || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(setup.secret);
      setSecretCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setSecretCopied(false), 2000);
    } catch {
      // Clipboard may be blocked in restricted contexts; manual text remains selectable.
    }
  };

  const copyRecoveryCodes = async () => {
    if (!recoveryCodes || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join("\n"));
      setCodesCopied(true);
      push("success", t("security.codesCopied"));
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCodesCopied(false), 2000);
    } catch {
      // Clipboard blocked: codes remain selectable on screen.
    }
  };

  const downloadRecoveryCodes = () => {
    if (!recoveryCodes) return;
    const blob = new Blob([`${recoveryCodes.join("\n")}\n`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "tasker-recovery-codes.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <section aria-label={t("mfa.title")}>
      <SettingsGroup
        title={t("mfa.title")}
        description={enabled ? t("mfa.subtitleEnabled") : t("mfa.subtitleDisabled")}
        icon={enabled ? <ShieldCheck className="text-success" /> : <ShieldAlert className="text-warning" />}
        badge={
          enabled ? (
            <SettingsStatusBadge tone="success">
              {t("security.mfaEnabledBadge")}
            </SettingsStatusBadge>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <SettingsStatusBadge tone="neutral">
                {t("security.mfaDisabledBadge")}
              </SettingsStatusBadge>
              <SettingsStatusBadge tone="warning">
                {t("security.mfaRecommendedBadge")}
              </SettingsStatusBadge>
            </div>
          )
        }
        action={
          !enabled && !setup && !recoveryCodes ? (
            <Button
              size="sm"
              onClick={() => startSetup.mutate()}
              disabled={startSetup.isPending}
              data-testid="mfa-start"
            >
              {startSetup.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  {t("mfa.preparing")}
                </>
              ) : (
                <>
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
                  {t("mfa.enable2fa")}
                </>
              )}
            </Button>
          ) : null
        }
      >
        {/* Enabled actions bar */}
        {enabled && !recoveryCodes ? (
          <div
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
            data-testid="mfa-enabled"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setFormError(null);
                  setPassword("");
                  setRegenOpen(true);
                }}
                data-testid="mfa-regenerate"
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden />
                {t("mfa.newRecoveryCodes")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => {
                  setFormError(null);
                  setPassword("");
                  setDisableOpen(true);
                }}
                data-testid="mfa-disable"
              >
                <ShieldOff className="h-3.5 w-3.5" aria-hidden />
                {t("mfa.disable2fa")}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Two-step enrollment flow */}
        {setup ? (
          <div className="space-y-5 px-4 py-4 sm:px-5 sm:py-5" data-testid="mfa-setup">
            <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
              <div
                className="shrink-0 rounded-lg border border-border bg-white p-2.5 shadow-sm"
                aria-hidden
              >
                <QRCodeSVG value={setup.uri} size={148} level="M" data-testid="mfa-qr" />
              </div>
              <div className="min-w-0 flex-1 space-y-2 text-xs">
                <p className="font-medium text-foreground">{t("mfa.scanTitle")}</p>
                <p className="text-muted-foreground">
                  {t("mfa.manualEntry")}
                  <button
                    type="button"
                    className="ms-1.5 font-medium text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                    onClick={() => setManualEntry((v) => !v)}
                  >
                    {manualEntry ? t("mfa.hide") : t("mfa.show")}
                  </button>
                </p>
                {manualEntry ? (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <code
                      dir="ltr"
                      className="block max-w-full break-all rounded-md border border-border/80 bg-muted/60 px-2.5 py-1 font-mono text-2xs text-foreground select-all"
                      data-testid="mfa-secret"
                    >
                      {setup.secret}
                    </code>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void copySecret()}
                    >
                      {secretCopied ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-success" aria-hidden />
                          {t("security.secretCopied")}
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden />
                          {t("security.copySecret")}
                        </>
                      )}
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>

            <form
              className="flex flex-col gap-3 border-t border-border/70 pt-4 sm:max-w-sm"
              onSubmit={(e) => {
                e.preventDefault();
                if (formatCode(code).length !== 6) {
                  setFormError(t("mfa.errors.enterCode"));
                  return;
                }
                enable.mutate();
              }}
              noValidate
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="mfa-code">{t("mfa.codeLabel")}</Label>
                <Input
                  id="mfa-code"
                  dir="ltr"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(formatCode(e.target.value))}
                  placeholder="000000"
                  className="w-36 font-mono text-base tracking-[0.25em] tabular-nums"
                  autoFocus
                  data-testid="mfa-code-input"
                />
              </div>
              {formError ? (
                <p className="flex items-center gap-1.5 text-2xs text-destructive" role="alert">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span>{formError}</span>
                </p>
              ) : null}
              <div className="flex items-center gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={formatCode(code).length !== 6 || enable.isPending}
                  data-testid="mfa-enable-submit"
                >
                  {enable.isPending ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      {t("mfa.verifying")}
                    </>
                  ) : (
                    t("mfa.verifyEnable")
                  )}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={resetSetup}>
                  {t("actions.cancel")}
                </Button>
              </div>
            </form>
          </div>
        ) : null}

        {/* One-time recovery codes reveal */}
        {recoveryCodes ? (
          <div className="space-y-4 px-4 py-4 sm:px-5 sm:py-5" data-testid="mfa-recovery">
            <div
              className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-3 text-xs"
              role="alert"
            >
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
              <div className="space-y-1">
                <p className="font-medium text-foreground">{t("mfa.recoveryWarning")}</p>
                <p className="text-muted-foreground">{t("mfa.recoveryInfo")}</p>
              </div>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              <ul
                dir="ltr"
                className={cn(
                  "grid w-fit grid-cols-2 gap-x-8 gap-y-1.5 rounded-lg border border-border/80 bg-muted/40 px-4 py-3",
                  "font-mono text-sm tabular-nums text-foreground",
                )}
              >
                {recoveryCodes.map((c) => (
                  <li key={c} data-testid="mfa-recovery-code" className="select-all">
                    {c}
                  </li>
                ))}
              </ul>

              <div className="flex flex-row gap-2 sm:flex-col">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copyRecoveryCodes()}
                >
                  {codesCopied ? (
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden />
                  )}
                  {t("security.copyCodes")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={downloadRecoveryCodes}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  {t("security.downloadCodes")}
                </Button>
              </div>
            </div>

            <label className="flex max-w-lg cursor-pointer items-start gap-2.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-[hsl(var(--primary))]"
                data-testid="mfa-recovery-ack"
              />
              <span className="leading-relaxed">{t("mfa.ackLabel")}</span>
            </label>

            <Button
              size="sm"
              disabled={!acknowledged}
              onClick={() => setRecoveryCodes(null)}
              data-testid="mfa-recovery-done"
            >
              {t("mfa.ackButton")}
            </Button>
          </div>
        ) : null}
      </SettingsGroup>

      {/* Password re-authentication dialogs */}
      <ConfirmDialog
        open={disableOpen}
        onOpenChange={closeDisableDialog}
        title={t("mfa.disableConfirm.title")}
        description={t("mfa.disableConfirm.description")}
        confirmLabel={t("mfa.disable2fa")}
        cancelLabel={t("actions.cancel")}
        pending={disable.isPending}
        onConfirm={() => disable.mutate()}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="mfa-disable-password">{t("password.current")}</Label>
          <Input
            id="mfa-disable-password"
            type="password"
            dir="ltr"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && password && !disable.isPending) {
                e.preventDefault();
                disable.mutate();
              }
            }}
            autoFocus
            data-testid="mfa-disable-password"
          />
          {formError ? (
            <p className="flex items-center gap-1.5 text-2xs text-destructive" role="alert">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{formError}</span>
            </p>
          ) : null}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={regenOpen}
        onOpenChange={closeRegenDialog}
        title={t("mfa.regenConfirm.title")}
        description={t("mfa.regenConfirm.description")}
        confirmLabel={t("mfa.regenConfirm.confirm")}
        cancelLabel={t("actions.cancel")}
        destructive={false}
        pending={regenerate.isPending}
        onConfirm={() => regenerate.mutate()}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="mfa-regen-password">{t("password.current")}</Label>
          <Input
            id="mfa-regen-password"
            type="password"
            dir="ltr"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && password && !regenerate.isPending) {
                e.preventDefault();
                regenerate.mutate();
              }
            }}
            autoFocus
            data-testid="mfa-regen-password"
          />
          {formError ? (
            <p className="flex items-center gap-1.5 text-2xs text-destructive" role="alert">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{formError}</span>
            </p>
          ) : null}
        </div>
      </ConfirmDialog>
    </section>
  );
}

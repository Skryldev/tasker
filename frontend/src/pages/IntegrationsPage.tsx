/**
 * Integration settings (Phase 8B/8C): team integration lifecycle — create,
 * enable/disable, secret rotation (one-time disclosure), repository sync,
 * and delivery inspection with audited replay. Authorization is enforced by
 * the backend; the UI only reflects responses.
 *
 * Component set follows the existing design system (button/dialog/input/
 * select + badge); the `integrations` namespace is registered in
 * i18n/config.ts (ADR-0024 §5). Secrets live in transient state only.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/api/client";
import { useAuth } from "@/lib/auth";
import { useWorkspace } from "@/lib/workspace";
import { integrationsApi, type Delivery, type Integration } from "@/api/integrations";

/** Secrets live in transient state only; cleared on dialog close. */
type SecretDisclosure = { secret: string } | null;

const DELIVERY_STATUSES = [
  "pending",
  "processing",
  "processed",
  "retryable_failed",
  "dead_letter",
  "unsupported",
] as const;

function statusTone(status: Delivery["status"]): string {
  switch (status) {
    case "processed":
      return "text-emerald-600";
    case "dead_letter":
      return "text-red-600";
    case "retryable_failed":
      return "text-amber-600";
    case "unsupported":
      return "text-muted-foreground";
    default:
      return "";
  }
}

export default function IntegrationsPage({ teamId: teamIdProp }: { teamId?: string }) {
  const { t } = useTranslation("integrations");
  const { user } = useAuth();
  const { teamId: workspaceTeamId } = useWorkspace();
  const teamId = teamIdProp ?? workspaceTeamId ?? "";
  const canManage = user?.instance_role === "owner";

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [selected, setSelected] = useState<Integration | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [deliveryTotal, setDeliveryTotal] = useState(0);
  const [deliveryPage, setDeliveryPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [secret, setSecret] = useState<SecretDisclosure>(null);
  const [busy, setBusy] = useState(false);
  const [replayTarget, setReplayTarget] = useState<Delivery | null>(null);
  const [replayReason, setReplayReason] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newProvider, setNewProvider] = useState("github");

  const load = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    setError(null);
    try {
      const page = await integrationsApi.list(teamId);
      setIntegrations(page.items);
      setSelected((prev) => page.items.find((i) => i.id === prev?.id) ?? page.items[0] ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  const loadDeliveries = useCallback(async () => {
    if (!teamId || !selected) return;
    try {
      const page = await integrationsApi.deliveries(teamId, selected.id, {
        page: deliveryPage,
        page_size: 10,
        status: statusFilter || undefined,
      });
      setDeliveries(page.items);
      setDeliveryTotal(page.total);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }, [teamId, selected, deliveryPage, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void loadDeliveries();
  }, [loadDeliveries]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const createIntegration = async () => {
    if (!teamId || !newName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await integrationsApi.create(teamId, {
        name: newName.trim(),
        provider: newProvider,
      });
      // One-time secret disclosure.
      if (created.webhook_secret) {
        setSecret({ secret: created.webhook_secret });
      }
      setCreateOpen(false);
      setNewName("");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async (integration: Integration) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await integrationsApi.rotateSecret(
        teamId,
        integration.id,
        integration.credential?.credential_version ?? 1,
      );
      if (updated.webhook_secret) {
        setSecret({ secret: updated.webhook_secret });
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const replay = async () => {
    if (!teamId || !selected || !replayTarget) return;
    setBusy(true);
    setError(null);
    try {
      await integrationsApi.replay(teamId, selected.id, replayTarget.id, replayReason || undefined);
      setReplayTarget(null);
      setReplayReason("");
      await loadDeliveries();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!teamId) {
    return <div className="p-6 text-muted-foreground">{t("noTeam")}</div>;
  }

  return (
    <div className="space-y-6 p-6" data-testid="integrations-page">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        {canManage && (
          <Button onClick={() => setCreateOpen(true)} data-testid="integrations-create">
            {t("create")}
          </Button>
        )}
      </div>

      {error && (
        <div className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-700" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-24 w-full animate-pulse rounded bg-muted" />
      ) : integrations.length === 0 ? (
        <div className="text-muted-foreground">{t("empty")}</div>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-2 pr-4">{t("name")}</th>
              <th className="py-2 pr-4">{t("provider")}</th>
              <th className="py-2 pr-4">{t("status")}</th>
              <th className="py-2 pr-4">{t("secretVersion")}</th>
            </tr>
          </thead>
          <tbody>
            {integrations.map((integration) => (
              <tr
                key={integration.id}
                data-testid={`integration-row-${integration.name}`}
                className={`cursor-pointer border-b ${selected?.id === integration.id ? "bg-muted/50" : ""}`}
                onClick={() => setSelected(integration)}
              >
                <td className="py-2 pr-4 font-medium">{integration.name}</td>
                <td className="py-2 pr-4">{integration.provider}</td>
                <td className="py-2 pr-4">
                  {integration.archived_at
                    ? t("states.archived")
                    : integration.enabled
                      ? t("states.enabled")
                      : t("states.disabled")}
                </td>
                <td className="py-2 pr-4">
                  {integration.credential?.active
                    ? `v${integration.credential.credential_version}`
                    : t("states.revoked")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selected && (
        <div className="space-y-4 rounded-lg border p-4" data-testid="integration-detail">
          <h2 className="font-semibold">{selected.name}</h2>
          <div className="text-sm text-muted-foreground">
            {t("webhookUrl")}: <code>{selected.webhook_url_path}</code>
          </div>

          {canManage && !selected.archived_at && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => integrationsApi.disable(teamId, selected.id))}>
                {t("actions.disable")}
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => integrationsApi.enable(teamId, selected.id))}>
                {t("actions.enable")}
              </Button>
              <Button size="sm" variant="outline" disabled={busy || !selected.credential?.active} onClick={() => void rotate(selected)}>
                {t("actions.rotateSecret")}
              </Button>
              <Button size="sm" variant="outline" disabled={busy || !selected.credential?.active} onClick={() => void act(() => integrationsApi.revokeSecret(teamId, selected.id))}>
                {t("actions.revokeSecret")}
              </Button>
              {selected.credential && !selected.credential.active && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => integrationsApi.reProvisionSecret(teamId, selected.id))}>
                  {t("actions.reProvision")}
                </Button>
              )}
              {selected.provider === "github" && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => integrationsApi.sync(teamId, selected.id))}>
                  {t("actions.sync")}
                </Button>
              )}
              <Button size="sm" variant="destructive" disabled={busy} onClick={() => { if (window.confirm(t("confirmArchive"))) void act(() => integrationsApi.archive(teamId, selected.id)); }}>
                {t("actions.archive")}
              </Button>
            </div>
          )}

          {/* Delivery inspection */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <h3 className="font-medium">{t("deliveries.title")}</h3>
              <Select
                value={statusFilter || "all"}
                onValueChange={(v) => {
                  setStatusFilter(v === "all" ? "" : v);
                  setDeliveryPage(1);
                }}
              >
                <SelectTrigger className="w-44">
                  <SelectValue placeholder={t("deliveries.allStatuses")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("deliveries.allStatuses")}</SelectItem>
                  {DELIVERY_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {t(`statuses.${s}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {deliveries.length === 0 ? (
              <div className="text-sm text-muted-foreground">{t("deliveries.empty")}</div>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-4">{t("deliveries.deliveryId")}</th>
                    <th className="py-2 pr-4">{t("deliveries.event")}</th>
                    <th className="py-2 pr-4">{t("deliveries.status")}</th>
                    <th className="py-2 pr-4">{t("deliveries.attempts")}</th>
                    <th className="py-2 pr-4">{t("deliveries.lastError")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => (
                    <DeliveryRow
                      key={d.id}
                      delivery={d}
                      canReplay={canManage && d.status === "dead_letter"}
                      onReplay={() => setReplayTarget(d)}
                      tone={statusTone(d.status)}
                      statusLabel={t(`statuses.${d.status}`)}
                      replayLabel={t("actions.replay")}
                    />
                  ))}
                </tbody>
              </table>
            )}
            {deliveryTotal > 10 && (
              <div className="flex items-center gap-2 text-sm">
                <Button size="sm" variant="ghost" disabled={deliveryPage === 1} onClick={() => setDeliveryPage((p) => Math.max(1, p - 1))}>
                  {t("deliveries.prev")}
                </Button>
                <span aria-live="polite">
                  {deliveryPage} / {Math.ceil(deliveryTotal / 10)}
                </span>
                <Button size="sm" variant="ghost" disabled={deliveryPage * 10 >= deliveryTotal} onClick={() => setDeliveryPage((p) => p + 1)}>
                  {t("deliveries.next")}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("createTitle")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-sm" htmlFor="integration-name">
                {t("name")}
              </label>
              <Input id="integration-name" value={newName} onChange={(e) => setNewName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-sm">{t("provider")}</label>
              <Select value={newProvider} onValueChange={setNewProvider}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="github">GitHub</SelectItem>
                  <SelectItem value="gitlab">GitLab</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              {t("cancel")}
            </Button>
            <Button disabled={busy || !newName.trim()} onClick={() => void createIntegration()}>
              {t("create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* One-time secret disclosure */}
      <Dialog open={secret !== null} onOpenChange={(open) => !open && setSecret(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("secret.title")}</DialogTitle>
          </DialogHeader>
          <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
            {t("secret.warning")}
          </p>
          <code className="block break-all rounded bg-muted p-2 font-mono text-xs" data-testid="disclosed-secret">
            {secret?.secret}
          </code>
          <DialogFooter>
            <Button onClick={() => void navigator.clipboard.writeText(secret?.secret ?? "")}>
              {t("secret.copy")}
            </Button>
            <Button variant="outline" onClick={() => setSecret(null)}>
              {t("done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Replay confirmation */}
      <Dialog open={replayTarget !== null} onOpenChange={(open) => !open && setReplayTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("replay.title")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("replay.confirmPrefix")} <span className="font-mono">{replayTarget?.delivery_id}</span>
          </p>
          <Input
            placeholder={t("replay.reasonPlaceholder")}
            value={replayReason}
            onChange={(e) => setReplayReason(e.target.value)}
            aria-label={t("replay.reasonPlaceholder")}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setReplayTarget(null)}>
              {t("cancel")}
            </Button>
            <Button disabled={busy} onClick={() => void replay()}>
              {t("actions.replay")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Delivery row (inline to avoid a table-component dependency). */
function DeliveryRow({
  delivery,
  canReplay,
  onReplay,
  tone,
  statusLabel,
  replayLabel,
}: {
  delivery: Delivery;
  canReplay: boolean;
  onReplay: () => void;
  tone: string;
  statusLabel: string;
  replayLabel: string;
}) {
  return (
    <tr className="border-b" data-testid={`delivery-${delivery.delivery_id}`}>
      <td className="py-2 pr-4 font-mono text-xs">{delivery.delivery_id}</td>
      <td className="py-2 pr-4">{delivery.event_type}</td>
      <td className={`py-2 pr-4 ${tone}`}>{statusLabel}</td>
      <td className="py-2 pr-4">{delivery.attempts}</td>
      <td className="py-2 pr-4 text-xs">{delivery.last_error_detail ?? "—"}</td>
      <td className="py-2">
        {canReplay && (
          <Button size="sm" variant="outline" onClick={onReplay}>
            {replayLabel}
          </Button>
        )}
      </td>
    </tr>
  );
}

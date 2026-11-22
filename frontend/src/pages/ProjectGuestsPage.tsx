import { useState } from "react";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, UserPlus, Users } from "lucide-react";
import { api, ApiError } from "@/api/client";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Badge, Skeleton } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/app/EmptyState";
import { useTranslation } from "react-i18next";
import { useToast } from "@/components/ui/toast";
import { useApiErrorMessage } from "@/i18n/useApiError";
import { timeAgo } from "@/lib/utils";

/** Guest roster management for one project (Manager+). Guests get read-only
 *  access to this project only. */
export function ProjectGuestsPage() {
  const { t } = useTranslation("common");
  const errorMessage = useApiErrorMessage();
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const { push } = useToast();
  const { confirm, element: confirmElement } = useConfirmDialog();
  const [addOpen, setAddOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);

  const project = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.getProject(projectId!),
    enabled: Boolean(projectId),
  });
  const guests = useQuery({
    queryKey: ["guests", projectId],
    queryFn: () => api.listGuests(projectId!),
    enabled: Boolean(projectId),
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["guests", projectId] });
  };

  const grant = useMutation({
    mutationFn: () => api.grantGuest(projectId!, email.trim()),
    onSuccess: () => {
      push("success", t("projectGuests.added"), email);
      setEmail("");
      setError(null);
      setAddOpen(false);
      invalidate();
    },
    onError: (err) =>
      setError(err instanceof ApiError ? err.message : "Could not add the guest."),
  });

  const revoke = useMutation({
    mutationFn: (userId: string) => api.revokeGuest(projectId!, userId),
    onSuccess: () => {
      push("info", "Guest access revoked");
      invalidate();
    },
    onError: (err) =>
      push("error", t("projectGuests.revokeFailed"), errorMessage(err)),
  });

  const confirmRevoke = (name: string, userId: string) => {
    confirm({
      title: "Revoke guest access?",
      description: `${name} loses read-only access to this project.`,
      confirmLabel: "Revoke access",
      action: () => revoke.mutate(userId),
    });
  };

  if (project.isError) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        <EmptyState
          icon={<Users className="h-8 w-8" />}
          title={t("project.unavailable")}
          description={t("projectGuests.unavailableDetail")}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl p-6">
      {confirmElement}
      <header className="mb-5 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">
            {t("projectGuests.title", { name: project.data?.name ?? "…" })}
          </h1>
          <p className="text-xs text-muted-foreground">
            {t("projectGuests.subtitle")}
          </p>
        </div>
        <Button size="sm" onClick={() => setAddOpen(true)} data-testid="add-guest">
          <UserPlus /> {t("projectGuests.add")}
        </Button>
      </header>

      {guests.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : (guests.data?.items.length ?? 0) === 0 ? (
        <EmptyState
          icon={<Users className="h-8 w-8" />}
          title={t("projectGuests.none")}
          description={t("projectGuests.noneDesc")}
          action={
            <Button onClick={() => setAddOpen(true)}>
              <UserPlus /> {t("projectGuests.add")}
            </Button>
          }
        />
      ) : (
        <ul className="overflow-hidden rounded-sg border" data-testid="guest-list">
          {guests.data!.items.map((guest) => (
            <li
              key={guest.user.id}
              className="flex items-center gap-3 border-b px-4 py-2.5 last:border-0"
            >
              <Avatar name={guest.user.display_name} size="md" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {guest.user.display_name}
                  <Badge variant="muted" className="ms-2">
                    {guest.role}
                  </Badge>
                </p>
                <p className="truncate text-2xs text-muted-foreground">
                  {t("projectGuests.grantedMeta", { email: guest.user.email, when: timeAgo(guest.created_at), by: guest.granted_by?.display_name ?? "" })}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("projectGuests.revokeAria", { name: guest.user.display_name })}
                title={t("guests.revokeConfirm.confirm")}
                onClick={() => confirmRevoke(guest.user.display_name, guest.user.id)}
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                data-testid={`revoke-${guest.user.id}`}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <p className="mt-4 text-2xs text-muted-foreground">
        <Link to={`/projects/${projectId}`} className="text-primary hover:underline">
          ← {t("projectGuests.back")}
        </Link>
      </p>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("projectGuests.add")}</DialogTitle>
            <DialogDescription>
              {t("projectGuests.addDesc")}
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!email.trim()) {
                setError("Email is required.");
                return;
              }
              setError(null);
              grant.mutate();
            }}
            noValidate
            data-testid="add-guest-form"
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="guest-email">{t("login.email")}</Label>
              <Input
                id="guest-email"
                type="email"
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="guest@company.com"
                autoFocus
                data-testid="guest-email-input"
              />
            </div>
            {error ? <p className="text-2xs text-destructive" role="alert">{error}</p> : null}
            <DialogFooter>
              <Button variant="outline" onClick={() => setAddOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={grant.isPending} data-testid="guest-submit">
                {grant.isPending ? "Adding…" : "Grant access"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

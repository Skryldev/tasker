/**
 * Schedule card (Increment 20): the rule's durable schedule — state, next
 * occurrence, recurrence description, lifecycle controls (pause/resume/
 * cancel), and the immutable occurrence history. Displayed for
 * schedule-triggered rules; lifecycle operations are Owner/Admin (backend
 * enforced); reads Manager+.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CalendarClock, Pause, Play, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ApiError } from "@/api/client";
import {
  rulesApi,
  type AutomationSchedule,
  type ScheduleOccurrence,
} from "@/api/rules";

function describeDefinition(
  definition: AutomationSchedule["definition"],
  t: (key: string, vars?: Record<string, unknown>) => string,
): string {
  switch (definition.kind) {
    case "once":
      return definition.at
        ? t("schedule.onceAt", { at: new Date(definition.at).toLocaleString() })
        : t("schedule.once");
    case "daily":
      return t("schedule.daily", { time: definition.time ?? "" });
    case "weekly":
      return t("schedule.weekly", {
        days: (definition.weekdays ?? [])
          .map((d) => t(`schedule.weekday.${d}`))
          .join(", "),
        time: definition.time ?? "",
      });
    case "monthly":
      return t("schedule.monthly", {
        day: definition.day_of_month ?? 1,
        time: definition.time ?? "",
      });
    case "interval":
      return t("schedule.interval", { minutes: definition.every_minutes ?? 0 });
  }
}

export default function RuleScheduleCard({ ruleId }: { ruleId: string }) {
  const { t } = useTranslation("automations");
  const [schedule, setSchedule] = useState<AutomationSchedule | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [occurrences, setOccurrences] = useState<ScheduleOccurrence[] | null>(null);
  const [occurrencesOpen, setOccurrencesOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setSchedule(await rulesApi.getSchedule(ruleId));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setSchedule(null);
      } else {
        setError(err instanceof ApiError ? err.message : String(err));
      }
    } finally {
      setLoading(false);
    }
  }, [ruleId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<AutomationSchedule>) => {
    setBusy(true);
    setError(null);
    try {
      setSchedule(await fn());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const loadOccurrences = async () => {
    try {
      const page = await rulesApi.scheduleOccurrences(ruleId, { page_size: 10 });
      setOccurrences(page.items);
      setOccurrencesOpen(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  };

  if (loading) {
    return <p className="text-sm text-muted-foreground">{t("loading")}</p>;
  }
  if (!schedule) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="schedule-none">
        {t("schedule.none")}
      </p>
    );
  }

  const stateTone =
    schedule.state === "active"
      ? "default"
      : schedule.state === "paused"
        ? "muted"
        : "outline";

  return (
    <section className="space-y-2 rounded-sg border border-border/70 p-3" data-testid="schedule-card">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <CalendarClock className="h-4 w-4" /> {t("schedule.title")}
        </h3>
        <Badge variant={stateTone} className="text-xs" data-testid="schedule-state">
          {t(`schedule.state.${schedule.state}`)}
        </Badge>
        <div className="ms-auto flex gap-1.5">
          {schedule.state === "active" || schedule.state === "paused" ? (
            <>
              {schedule.state === "active" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void act(() => rulesApi.pauseSchedule(ruleId))}
                  data-testid="schedule-pause"
                >
                  <Pause className="h-3.5 w-3.5" /> {t("schedule.pause")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void act(() => rulesApi.resumeSchedule(ruleId))}
                  data-testid="schedule-resume"
                >
                  <Play className="h-3.5 w-3.5" /> {t("schedule.resume")}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setCancelOpen(true)}
                data-testid="schedule-cancel"
              >
                <XCircle className="h-3.5 w-3.5" /> {t("schedule.cancel")}
              </Button>
            </>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => void loadOccurrences()}>
            {t("schedule.occurrences")}
          </Button>
        </div>
      </div>

      <p className="text-sm" data-testid="schedule-description">
        {describeDefinition(schedule.definition, t)}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("schedule.timezone", { zone: schedule.timezone })} ·{" "}
        {schedule.next_due_at
          ? t("schedule.nextFire", {
              time: new Date(schedule.next_due_at).toLocaleString(),
            })
          : t("schedule.noNextFire")}
      </p>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {occurrencesOpen ? (
        <div className="space-y-1" data-testid="schedule-occurrences">
          <p className="text-xs font-medium text-muted-foreground">
            {t("schedule.occurrenceHistory")}
          </p>
          {(occurrences ?? []).length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("schedule.noOccurrences")}</p>
          ) : (
            (occurrences ?? []).map((occ) => (
              <p key={occ.id} className="text-xs">
                <span className="text-muted-foreground">
                  {new Date(occ.scheduled_at).toLocaleString()}
                </span>{" "}
                · {t(`schedule.occState.${occ.state}`)}
                {occ.skip_reason ? (
                  <span className="text-muted-foreground"> ({t(`schedule.skip.${occ.skip_reason}`)})</span>
                ) : null}{" "}
                · {t("schedule.versionN", { version: occ.rule_version })}
              </p>
            ))
          )}
        </div>
      ) : null}

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={(open) => !open && setCancelOpen(false)}
        title={t("schedule.cancelTitle")}
        description={t("schedule.cancelConfirm")}
        confirmLabel={t("schedule.cancel")}
        onConfirm={() => {
          setCancelOpen(false);
          void act(() => rulesApi.cancelSchedule(ruleId));
        }}
      />
    </section>
  );
}

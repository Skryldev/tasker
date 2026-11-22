"""Wire the schedule editor + card into AutomationsPage (Increment 20)."""

path = "frontend/src/pages/AutomationsPage.tsx"
s = open(path, encoding="utf-8").read()

s = s.replace(
    'import RuleDryRunDialog from "@/components/app/RuleDryRunDialog";',
    'import RuleDryRunDialog from "@/components/app/RuleDryRunDialog";\n'
    'import RuleScheduleCard from "@/components/app/RuleScheduleCard";\n'
    'import { TimezoneSelect, timezoneValue } from "@/components/app/TimezoneSelect";',
)
s = s.replace(
    """  type RuleTrigger,
  type RuleVersion,
} from "@/api/rules";""",
    """  type RuleTrigger,
  type RuleVersion,
  type ScheduleKind,
  type SchedulePutRequest,
} from "@/api/rules";""",
)

# RuleDetail: schedule card for schedule rules
s = s.replace(
    """      {versionsOpen ? <VersionsDialog rule={rule} onClose={() => setVersionsOpen(false)} /> : null}""",
    """      {rule.trigger_type === "schedule" ? <RuleScheduleCard ruleId={rule.id} /> : null}
      {versionsOpen ? <VersionsDialog rule={rule} onClose={() => setVersionsOpen(false)} /> : null}""",
)

# Editor state: schedule definition
s = s.replace(
    """  const [dryRunOpen, setDryRunOpen] = useState(false);

  const namespace = triggerNamespace(trigger);""",
    """  const [dryRunOpen, setDryRunOpen] = useState(false);
  const [schedule, setSchedule] = useState<{
    kind: ScheduleKind;
    time: string;
    weekdays: string;
    day_of_month: string;
    at: string;
    every_minutes: string;
    timezone: string;
  }>({
    kind: "daily",
    time: "09:00",
    weekdays: "1",
    day_of_month: "1",
    at: "",
    every_minutes: "60",
    timezone: "UTC",
  });

  const namespace = triggerNamespace(trigger);""",
)

# save(): PUT the schedule when the trigger is schedule
old_save = """      const conditionPayload = condition as RuleCondition;
      if (rule) {
        const updated = await rulesApi.update(rule.id, {
          name,
          description: description || null,
          trigger_type: trigger,
          condition: conditionPayload,
          actions,
          enabled,
          expected_version: rule.current_version,
        });
        await onSaved(updated.id);
      } else {
        const created = await rulesApi.create(teamId, {
          name,
          description: description || undefined,
          trigger_type: trigger,
          condition: conditionPayload,
          actions,
          enabled,
        });
        await onSaved(created.id);
      }"""
new_save = """      const conditionPayload = condition as RuleCondition;
      let savedId: string;
      if (rule) {
        const updated = await rulesApi.update(rule.id, {
          name,
          description: description || null,
          trigger_type: trigger,
          condition: conditionPayload,
          actions,
          enabled,
          expected_version: rule.current_version,
        });
        savedId = updated.id;
      } else {
        const created = await rulesApi.create(teamId, {
          name,
          description: description || undefined,
          trigger_type: trigger,
          condition: conditionPayload,
          actions,
          enabled,
        });
        savedId = created.id;
      }
      if (trigger === "schedule") {
        const def: SchedulePutRequest = {
          kind: schedule.kind,
          timezone: schedule.timezone,
        };
        if (schedule.kind === "once") def.at = schedule.at;
        if (
          schedule.kind === "daily" ||
          schedule.kind === "weekly" ||
          schedule.kind === "monthly"
        ) {
          def.time = schedule.time;
        }
        if (schedule.kind === "weekly") {
          def.weekdays = schedule.weekdays
            .split(",")
            .map((v) => Number(v.trim()))
            .filter((v) => v >= 1 && v <= 7);
        }
        if (schedule.kind === "monthly") {
          def.day_of_month = Number(schedule.day_of_month) || 1;
        }
        if (schedule.kind === "interval") {
          def.every_minutes = Number(schedule.every_minutes) || 60;
          if (schedule.at) def.start_at = schedule.at;
        }
        await rulesApi.putSchedule(savedId, def);
      }
      await onSaved(savedId);"""
assert old_save in s, "save block"
s = s.replace(old_save, new_save, 1)

# Schedule editor UI before the condition builder
editor = """          {trigger === "schedule" ? (
            <div
              className="grid gap-2 rounded-sg border border-border/70 p-3"
              data-testid="schedule-editor"
            >
              <Label>{t("schedule.editorTitle")}</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={schedule.kind}
                  onValueChange={(v) =>
                    setSchedule((prev) => ({ ...prev, kind: v as ScheduleKind }))
                  }
                >
                  <SelectTrigger className="h-8 w-40" aria-label={t("schedule.kind")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(["once", "daily", "weekly", "monthly", "interval"] as ScheduleKind[]).map(
                      (kind) => (
                        <SelectItem key={kind} value={kind}>
                          {t(`schedule.kinds.${kind}`)}
                        </SelectItem>
                      ),
                    )}
                  </SelectContent>
                </Select>
                {schedule.kind === "once" ? (
                  <Input
                    className="h-8 w-64"
                    dir="ltr"
                    placeholder={t("schedule.atPlaceholder")}
                    aria-label={t("schedule.at")}
                    value={schedule.at}
                    onChange={(e) => setSchedule((prev) => ({ ...prev, at: e.target.value }))}
                  />
                ) : null}
                {schedule.kind === "daily" ||
                schedule.kind === "weekly" ||
                schedule.kind === "monthly" ? (
                  <Input
                    className="h-8 w-24"
                    dir="ltr"
                    placeholder="HH:MM"
                    aria-label={t("schedule.time")}
                    value={schedule.time}
                    onChange={(e) => setSchedule((prev) => ({ ...prev, time: e.target.value }))}
                  />
                ) : null}
                {schedule.kind === "weekly" ? (
                  <Input
                    className="h-8 w-28"
                    dir="ltr"
                    placeholder={t("schedule.weekdaysPlaceholder")}
                    aria-label={t("schedule.weekdays")}
                    value={schedule.weekdays}
                    onChange={(e) => setSchedule((prev) => ({ ...prev, weekdays: e.target.value }))}
                  />
                ) : null}
                {schedule.kind === "monthly" ? (
                  <Input
                    className="h-8 w-20"
                    dir="ltr"
                    aria-label={t("schedule.dayOfMonth")}
                    value={schedule.day_of_month}
                    onChange={(e) =>
                      setSchedule((prev) => ({ ...prev, day_of_month: e.target.value }))
                    }
                  />
                ) : null}
                {schedule.kind === "interval" ? (
                  <Input
                    className="h-8 w-28"
                    dir="ltr"
                    aria-label={t("schedule.everyMinutes")}
                    value={schedule.every_minutes}
                    onChange={(e) =>
                      setSchedule((prev) => ({ ...prev, every_minutes: e.target.value }))
                    }
                  />
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">
                  {t("schedule.timezoneLabel")}
                </span>
                <TimezoneSelect
                  id="schedule-timezone"
                  value={schedule.timezone}
                  onChange={(v) =>
                    setSchedule((prev) => ({ ...prev, timezone: timezoneValue(v) ?? "UTC" }))
                  }
                />
              </div>
              <p className="text-xs text-muted-foreground">{t("schedule.editorHint")}</p>
            </div>
          ) : null}

          <div className="grid gap-1.5">
            <Label>{t("condition.title")}</Label>"""
old_editor = """          <div className="grid gap-1.5">
            <Label>{t("condition.title")}</Label>"""
assert old_editor in s, "editor anchor"
s = s.replace(old_editor, editor, 1)

open(path, "w", encoding="utf-8", newline="\n").write(s)
print("editor wired")

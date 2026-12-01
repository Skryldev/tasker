import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DateField } from "@/components/ui/date-field";
import {
  FIELD_TYPE,
  isFilterUsable,
  makeCondition,
  operatorsFor,
  type FilterCondition,
  type FilterField,
  type FilterGroup,
  type FilterNode,
  type FilterOperator,
} from "@/lib/filters";
import { PRIORITIES, TASK_STATUSES, priorityKey, statusKey } from "@/lib/utils";
import type { Label, Member } from "@/api/client";
import { cn } from "@/lib/utils";

/**
 * Advanced filter builder (Phase 16 WS A1): a typed AND/OR condition-tree
 * editor over the whitelisted fields the backend compiler accepts. Purely
 * client-side editing; the server re-validates the tree on every use.
 */
export function FilterBuilder({
  open,
  onOpenChange,
  initial,
  members,
  labels,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: FilterGroup | null;
  members: Member[];
  labels: Label[];
  onApply: (filter: FilterGroup) => void;
}) {
  const { t } = useTranslation(["search", "common", "tasks"]);
  const [draft, setDraft] = useState<FilterGroup>(() => initial ?? starterTree());

  // Reload the draft when the dialog opens so external resets apply.
  useEffect(() => {
    if (open) setDraft(structuredClone(initial ?? starterTree()));
  }, [open, initial]);

  const usable = isFilterUsable(draft);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" data-testid="filter-builder">
        <DialogHeader>
          <DialogTitle>{t("search:builder.title")}</DialogTitle>
          <DialogDescription>{t("search:builder.description")}</DialogDescription>
        </DialogHeader>

        <div className="max-h-[24rem] overflow-y-auto pe-1">
          <GroupEditor
            group={draft}
            depth={0}
            members={members}
            labels={labels}
            onChange={setDraft}
            onRemove={undefined}
          />
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("search:builder.cancel")}
          </Button>
          <Button
            data-testid="filter-apply"
            disabled={!usable}
            onClick={() => {
              onApply(draft);
              onOpenChange(false);
            }}
          >
            {t("search:builder.apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function starterTree(): FilterGroup {
  return {
    kind: "group",
    op: "and",
    children: [makeCondition("status")],
  };
}

/** Recursive group editor. `depth` 0 is the root (no remove button). */
function GroupEditor({
  group,
  depth,
  members,
  labels,
  onChange,
  onRemove,
}: {
  group: FilterGroup;
  depth: number;
  members: Member[];
  labels: Label[];
  onChange: (next: FilterGroup) => void;
  onRemove?: () => void;
}) {
  const { t } = useTranslation(["search", "common", "tasks"]);
  const update = (children: FilterNode[], op = group.op) =>
    onChange({ ...group, op, children });

  return (
    <div
      className={cn(
        "rounded-lg border p-2",
        depth > 0 && "bg-muted/40",
      )}
      data-testid={`filter-group-${depth}`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            {t(depth === 0 ? "search:builder.matchAll" : "search:builder.group")}
          </span>
          <Select
            value={group.op}
            onValueChange={(v) => update(group.children, v as "and" | "or")}
          >
            <SelectTrigger className="h-7 w-[6.5rem]" aria-label={t("search:builder.groupOp")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="and">{t("search:builder.opAnd")}</SelectItem>
              <SelectItem value="or">{t("search:builder.opOr")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {onRemove ? (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label={t("search:builder.removeGroup")}
            onClick={onRemove}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        {group.children.map((child, idx) => {
          const setChild = (next: FilterNode) => {
            const children = [...group.children];
            children[idx] = next;
            update(children);
          };
          const removeChild = () => {
            const children = group.children.filter((_, i) => i !== idx);
            update(children.length > 0 ? children : [makeCondition("status")]);
          };
          if (child.kind === "group") {
            return (
              <GroupEditor
                key={idx}
                group={child}
                depth={depth + 1}
                members={members}
                labels={labels}
                onChange={setChild}
                onRemove={removeChild}
              />
            );
          }
          return (
            <ConditionRow
              key={idx}
              condition={child}
              members={members}
              labels={labels}
              onChange={setChild}
              onRemove={removeChild}
            />
          );
        })}
      </div>

      <div className="mt-2 flex gap-2">
        <Button
          variant="outline"
          size="sm"
          className="h-7"
          onClick={() => update([...group.children, makeCondition("status")])}
        >
          <Plus className="me-1 h-3.5 w-3.5" />
          {t("search:builder.addCondition")}
        </Button>
        {depth < 1 ? (
          <Button
            variant="outline"
            size="sm"
            className="h-7"
            onClick={() =>
              update([...group.children, { kind: "group", op: "and", children: [makeCondition("status")] }])
            }
          >
            <Plus className="me-1 h-3.5 w-3.5" />
            {t("search:builder.addGroup")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ConditionRow({
  condition,
  members,
  labels,
  onChange,
  onRemove,
}: {
  condition: FilterCondition;
  members: Member[];
  labels: Label[];
  onChange: (next: FilterCondition) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation(["search", "common", "tasks"]);
  const operators = operatorsFor(condition.field);

  const changeField = (field: FilterField) => {
    const next = makeCondition(field);
    onChange(next);
  };
  const changeOperator = (operator: FilterOperator) =>
    onChange({ ...condition, operator });

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="filter-condition">
      <Select value={condition.field} onValueChange={(v) => changeField(v as FilterField)}>
        <SelectTrigger className="h-7 w-36" aria-label={t("search:builder.field")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(FIELD_TYPE) as FilterField[]).map((f) => (
            <SelectItem key={f} value={f}>
              {t(`search:field.${f}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select value={condition.operator} onValueChange={(v) => changeOperator(v as FilterOperator)}>
        <SelectTrigger className="h-7 w-32" aria-label={t("search:builder.operator")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {operators.map((op) => (
            <SelectItem key={op} value={op}>
              {t(`search:operator.${op}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <ValueEditor condition={condition} members={members} labels={labels} onChange={onChange} />

      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7"
        aria-label={t("search:builder.removeCondition")}
        onClick={onRemove}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

/** Value editor keyed by field kind; operators that need no value render null. */
function ValueEditor({
  condition,
  members,
  labels,
  onChange,
}: {
  condition: FilterCondition;
  members: Member[];
  labels: Label[];
  onChange: (next: FilterCondition) => void;
}) {
  const { t } = useTranslation(["search", "common", "tasks"]);
  const kind = FIELD_TYPE[condition.field];

  if (condition.operator === "is_empty" || condition.operator === "is_not_empty") {
    return null;
  }

  if (kind === "enum") {
    const values = Array.isArray(condition.value) ? (condition.value as string[]) : [];
    const options = condition.field === "status" ? TASK_STATUSES : PRIORITIES;
    const keyOf = condition.field === "status" ? statusKey : priorityKey;
    const toggle = (v: string) => {
      const next = values.includes(v) ? values.filter((x) => x !== v) : [...values, v];
      onChange({ ...condition, value: next });
    };
    return (
      <div className="flex flex-wrap gap-1" data-testid="filter-value-enum">
        {options.map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => toggle(v)}
            aria-pressed={values.includes(v)}
            className={cn(
              "rounded-full border px-2 py-0.5 text-xs transition-colors",
              values.includes(v)
                ? "border-primary bg-primary/10 text-primary"
                : "text-muted-foreground hover:bg-accent",
            )}
          >
            {t(keyOf(v))}
          </button>
        ))}
      </div>
    );
  }

  if (kind === "user") {
    const value = typeof condition.value === "string" ? condition.value : "";
    return (
      <Select value={value} onValueChange={(v) => onChange({ ...condition, value: v })}>
        <SelectTrigger className="h-7 w-44" aria-label={t("search:builder.value")}>
          <SelectValue placeholder={t("search:builder.pickUser")} />
        </SelectTrigger>
        <SelectContent>
          {members.map((m) => (
            <SelectItem key={m.user.id} value={m.user.id}>
              {m.user.display_name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  if (kind === "label") {
    const values = Array.isArray(condition.value) ? (condition.value as string[]) : [];
    const toggle = (v: string) => {
      const next = values.includes(v) ? values.filter((x) => x !== v) : [...values, v];
      onChange({ ...condition, value: next });
    };
    return (
      <div className="flex flex-wrap gap-1" data-testid="filter-value-labels">
        {labels.map((l) => (
          <button
            key={l.id}
            type="button"
            onClick={() => toggle(l.id)}
            aria-pressed={values.includes(l.id)}
            className={cn(
              "rounded-full border px-2 py-0.5 text-xs transition-colors",
              values.includes(l.id)
                ? "border-primary bg-primary/10 text-primary"
                : "text-muted-foreground hover:bg-accent",
            )}
          >
            {l.name}
          </button>
        ))}
      </div>
    );
  }

  if (kind === "date") {
    if (condition.operator === "between") {
      const arr = Array.isArray(condition.value) ? (condition.value as string[]) : ["", ""];
      return (
        <div className="flex items-center gap-1.5">
          <DateField
            value={arr[0] || null}
            onChange={(v) => onChange({ ...condition, value: [v, arr[1] ?? ""] })}
            ariaLabel={t("search:builder.dateFrom")}
          />
          <span className="text-xs text-muted-foreground">→</span>
          <DateField
            value={arr[1] || null}
            onChange={(v) => onChange({ ...condition, value: [arr[0] ?? "", v] })}
            ariaLabel={t("search:builder.dateTo")}
          />
        </div>
      );
    }
    const single = typeof condition.value === "string" ? condition.value : "";
    return (
      <DateField
        value={single || null}
        onChange={(v) => onChange({ ...condition, value: v })}
        ariaLabel={t("search:builder.dateValue")}
      />
    );
  }

  if (kind === "bool") {
    const flag = condition.value !== false;
    return (
      <Select
        value={flag ? "true" : "false"}
        onValueChange={(v) => onChange({ ...condition, value: v === "true" })}
      >
        <SelectTrigger className="h-7 w-28" aria-label={t("search:builder.value")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="true">{t("search:builder.overdueYes")}</SelectItem>
          <SelectItem value="false">{t("search:builder.overdueNo")}</SelectItem>
        </SelectContent>
      </Select>
    );
  }

  // text
  const value = typeof condition.value === "string" ? condition.value : "";
  return (
    <Input
      value={value}
      onChange={(e) => onChange({ ...condition, value: e.target.value })}
      className="h-7 w-48"
      dir="auto"
      maxLength={200}
      aria-label={t("search:builder.textTerm")}
      data-testid="filter-text-term"
    />
  );
}

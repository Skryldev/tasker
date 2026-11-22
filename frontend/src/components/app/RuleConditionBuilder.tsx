/**
 * Visual editor for the rules condition DSL (docs/rules-engine.md). The
 * field registry, operators, and limits mirror the backend's closed
 * vocabulary — the builder can only produce conditions the server accepts,
 * and the server re-validates every write regardless.
 *
 * Namespace-locked: a rule's trigger fixes which fields may appear
 * (`task.*`/`event.*` for task triggers, `integration.*` for git triggers),
 * matching the server-side namespace validation.
 */

import { useTranslation } from "react-i18next";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { RuleAllGroup, RuleCompare, RuleCondition, RuleGroup } from "@/api/rules";

/** Live canonical task vocabulary (mirrors tasks::STATUSES). */
export const TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "resolved",
  "in_review",
  "closed",
] as const;

/** Live canonical priorities (mirrors tasks::PRIORITIES). */
export const TASK_PRIORITIES = [
  "none",
  "low",
  "medium",
  "high",
  "urgent",
  "critical",
] as const;

/** Server-side limits (rules::limits). */
export const CONDITION_MAX_DEPTH = 10;
export const CONDITION_MAX_NODES = 100;

type FieldKind = "status" | "priority" | "uuid" | "text";

interface FieldSpec {
  key: string;
  kind: FieldKind;
  nullable: boolean;
}

const TASK_FIELDS: FieldSpec[] = [
  { key: "task.status", kind: "status", nullable: false },
  { key: "task.priority", kind: "priority", nullable: false },
  { key: "task.assignee_id", kind: "uuid", nullable: true },
  { key: "task.reporter_id", kind: "uuid", nullable: true },
  { key: "event.actor_id", kind: "uuid", nullable: true },
  { key: "event.previous_status", kind: "status", nullable: true },
  { key: "event.new_status", kind: "status", nullable: true },
  { key: "event.previous_priority", kind: "priority", nullable: true },
  { key: "event.new_priority", kind: "priority", nullable: true },
];

const INTEGRATION_FIELDS: FieldSpec[] = [
  { key: "integration.provider", kind: "text", nullable: false },
  { key: "integration.event_type", kind: "text", nullable: false },
  { key: "integration.branch", kind: "text", nullable: false },
  { key: "integration.repository", kind: "text", nullable: false },
  { key: "integration.actor", kind: "text", nullable: false },
  { key: "integration.commit_count", kind: "text", nullable: false },
];

const COMPARE_OPS = ["EQ", "NEQ", "IN", "NOT_IN"] as const;
type CompareOp = (typeof COMPARE_OPS)[number];

/** Equality operators take one (nullable) value; IN operators take a list. */
function opTakesList(op: CompareOp): boolean {
  return op === "IN" || op === "NOT_IN";
}

export function fieldsForNamespace(namespace: "task" | "integration"): FieldSpec[] {
  return namespace === "task" ? TASK_FIELDS : INTEGRATION_FIELDS;
}

function isGroup(node: RuleCondition): node is RuleGroup {
  return "all" in node || "any" in node || "not" in node;
}

interface Counts {
  nodes: number;
}

function countNodes(node: RuleCondition): number {
  if (isGroup(node)) {
    const children = groupChildren(node);
    return 1 + children.reduce((sum, c) => sum + countNodes(c), 0);
  }
  return 1;
}

/** Children of a group in the union's single discriminant shape. */
function groupChildren(node: RuleGroup): RuleCondition[] {
  if ("not" in node) return [node.not];
  if ("all" in node) return node.all;
  return node.any;
}

/** Rewrite leaf fields after a namespace switch, dropping compare nodes
    whose field no longer exists (the server would reject them; the builder
    shows the user a clean slate instead). */
export function revalidateForNamespace(
  node: RuleCondition,
  namespace: "task" | "integration",
): RuleCondition | null {
  const valid = new Set(fieldsForNamespace(namespace).map((f) => f.key));
  const walk = (n: RuleCondition): RuleCondition | null => {
    if (!isGroup(n)) return valid.has(n.field) ? n : null;
    const children = groupChildren(n)
      .map((c) => walk(c))
      .filter((c): c is RuleCondition => c !== null);
    if ("not" in n) {
      const first = children[0];
      return first ? { not: first } : null;
    }
    if (children.length === 0) return null;
    return "all" in n ? { all: children } : { any: children };
  };
  return walk(node);
}


/** Registry field keys referenced anywhere in the condition tree (the
    dry-run sample editor pre-populates rows from these). */
export function conditionReferencedFields(node: RuleCondition | null): string[] {
  if (node === null) return [];
  if (isGroup(node)) {
    return groupChildren(node).flatMap((c) => conditionReferencedFields(c));
  }
  return [node.field];
}

export function newCompare(namespace: "task" | "integration"): RuleCompare {
  const fields = fieldsForNamespace(namespace);
  const first = fields[0];
  // The registries above are non-empty constants; this is an invariant.
  if (!first) throw new Error("condition field registry must never be empty");
  return { field: first.key, op: "EQ", value: null };
}

function newGroup(namespace: "task" | "integration"): RuleAllGroup {
  return { all: [newCompare(namespace)] };
}

interface BuilderProps {
  namespace: "task" | "integration";
  value: RuleCondition | null;
  onChange: (next: RuleCondition | null) => void;
  depth?: number;
  counts?: Counts;
}

/**
 * Controlled recursive editor. `null` value renders the empty-state affordance.
 */
export default function RuleConditionBuilder({
  namespace,
  value,
  onChange,
  depth = 0,
  counts,
}: BuilderProps) {
  const { t } = useTranslation("automations");
  const nodeCount = () => counts ?? { nodes: value ? countNodes(value) : 0 };

  if (value === null) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="condition-add-root"
        onClick={() => onChange(newCompare(namespace))}
        disabled={nodeCount().nodes >= CONDITION_MAX_NODES}
      >
        <Plus className="h-3.5 w-3.5" /> {t("condition.add")}
      </Button>
    );
  }

  return (
    <ConditionNode
      namespace={namespace}
      node={value}
      onChange={onChange}
      depth={depth}
      counts={nodeCount()}
    />
  );
}

interface NodeProps {
  namespace: "task" | "integration";
  node: RuleCondition;
  onChange: (next: RuleCondition | null) => void;
  depth: number;
  counts: Counts;
}

function ConditionNode({ namespace, node, onChange, depth, counts }: NodeProps) {
  const { t } = useTranslation("automations");

  if (isGroup(node)) {
    const kind: "all" | "any" | "not" = "all" in node ? "all" : "any" in node ? "any" : "not";
    const children = groupChildren(node);
    const setKind = (next: "all" | "any" | "not") => {
      if (next === kind) return;
      const child = children[0] ?? newCompare(namespace);
      if (next === "not") onChange({ not: child });
      else if (next === "all") onChange({ all: [child] });
      else onChange({ any: [child] });
    };
    const setChildren = (nextChildren: RuleCondition[]) => {
      if (nextChildren.length === 0) {
        onChange(null);
        return;
      }
      const firstChild = nextChildren[0];
      if (!firstChild) return;
      if (kind === "not") onChange({ not: firstChild });
      else if (kind === "all") onChange({ all: nextChildren });
      else onChange({ any: nextChildren });
    };
    const canAddChild =
      counts.nodes < CONDITION_MAX_NODES &&
      depth < CONDITION_MAX_DEPTH &&
      (kind !== "not" || children.length === 0);

    return (
      <div
        className="rounded-sg border border-border/70 p-2.5 space-y-2"
        data-testid="condition-group"
      >
        <div className="flex items-center gap-2">
          <Select value={kind} onValueChange={(v) => setKind(v as "all" | "any" | "not")}>
            <SelectTrigger className="h-7 w-28" aria-label={t("condition.groupKind")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("condition.all")}</SelectItem>
              <SelectItem value="any">{t("condition.any")}</SelectItem>
              <SelectItem value="not">{t("condition.not")}</SelectItem>
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">
            {kind === "not"
              ? t("condition.notHint")
              : t("condition.groupHint", { count: children.length })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="ms-auto h-7 w-7"
            aria-label={t("condition.removeGroup")}
            data-testid="condition-remove-group"
            onClick={() => onChange(null)}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
        <div className="space-y-2">
          {children.map((child, i) => (
            <ConditionNode
              key={i}
              namespace={namespace}
              node={child}
              onChange={(next) => {
                const nextChildren = [...children];
                if (next === null) nextChildren.splice(i, 1);
                else nextChildren[i] = next;
                setChildren(nextChildren);
              }}
              depth={depth + 1}
              counts={counts}
            />
          ))}
        </div>
        {canAddChild ? (
          <div className="flex gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setChildren([...children, newCompare(namespace)])
              }
              data-testid="condition-add-child"
            >
              <Plus className="h-3.5 w-3.5" /> {t("condition.addCondition")}
            </Button>
            {depth + 1 < CONDITION_MAX_DEPTH && kind !== "not" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setChildren([...children, newGroup(namespace)])}
                data-testid="condition-add-group"
              >
                <Plus className="h-3.5 w-3.5" /> {t("condition.addGroup")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  // Compare leaf.
  const fields = fieldsForNamespace(namespace);
  const spec = fields.find((f) => f.key === node.field) ?? fields[0];
  if (!spec) return null;
  const takesList = opTakesList(node.op);

  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      data-testid="condition-compare"
    >
      <Select
        value={spec.key}
        onValueChange={(field) => {
          onChange({ ...node, field, value: null, values: undefined });
        }}
      >
        <SelectTrigger className="h-8 w-52" aria-label={t("condition.field")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {fields.map((f) => (
            <SelectItem key={f.key} value={f.key}>
              {t(`fields.${f.key}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={node.op}
        onValueChange={(op) => {
          const nextOp = op as CompareOp;
          const next: RuleCompare = { ...node, op: nextOp };
          if (opTakesList(nextOp)) {
            next.values =
              node.values && node.values.length > 0
                ? node.values
                : node.value
                  ? [node.value]
                  : [];
            next.value = undefined;
          } else {
            next.value = node.values?.[0] ?? null;
            next.values = undefined;
          }
          onChange(next);
        }}
      >
        <SelectTrigger className="h-8 w-28" aria-label={t("condition.operator")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {COMPARE_OPS.map((op) => (
            <SelectItem key={op} value={op}>
              {t(`ops.${op}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ValueEditor
        spec={spec}
        takesList={takesList}
        node={node}
        onChange={onChange}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-7 w-7"
        aria-label={t("condition.removeCondition")}
        data-testid="condition-remove"
        onClick={() => onChange(null)}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

function ValueEditor({
  spec,
  takesList,
  node,
  onChange,
}: {
  spec: FieldSpec;
  takesList: boolean;
  node: RuleCompare;
  onChange: (next: RuleCondition | null) => void;
}) {
  const { t } = useTranslation("automations");

  if (takesList) {
    const values = node.values ?? [];
    return (
      <Input
        className="h-8 w-64"
        dir="ltr"
        placeholder={t("condition.valuesPlaceholder")}
        aria-label={t("condition.values")}
        value={values.join(", ")}
        onChange={(e) => {
          const next = e.target.value
            .split(",")
            .map((v) => v.trim())
            .filter((v) => v.length > 0);
          onChange({ ...node, values: next });
        }}
      />
    );
  }

  if (spec.kind === "status" || spec.kind === "priority") {
    const options = (spec.kind === "status" ? TASK_STATUSES : TASK_PRIORITIES) as readonly string[];
    // Radix Select forbids empty-string item values; the sentinel maps to a
    // DSL `null` operand (EQ null / NEQ null are valid).
    const NULL_SENTINEL = "__null__";
    return (
      <Select
        value={node.value ?? NULL_SENTINEL}
        onValueChange={(v) =>
          onChange({ ...node, value: v === NULL_SENTINEL ? null : v })
        }
      >
        <SelectTrigger className="h-8 w-44" aria-label={t("condition.value")}>
          <SelectValue placeholder={t("condition.valuePlaceholder")} />
        </SelectTrigger>
        <SelectContent>
          {spec.nullable ? (
            <SelectItem value={NULL_SENTINEL}>{t("condition.null")}</SelectItem>
          ) : null}
          {options.map((opt) => (
            <SelectItem key={opt} value={opt}>
              {t(`enums.${opt}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  return (
    <Input
      className="h-8 w-56"
      dir={spec.kind === "uuid" ? "ltr" : "auto"}
      placeholder={spec.kind === "uuid" ? t("condition.uuidPlaceholder") : t("condition.valuePlaceholder")}
      aria-label={t("condition.value")}
      value={node.value ?? ""}
      onChange={(e) => onChange({ ...node, value: e.target.value || null })}
    />
  );
}

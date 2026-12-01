/**
 * Client-side filter-tree model for advanced task filtering and saved
 * views (Phase 16 WS A1). Shapes mirror the backend compiler
 * (`backend/src/search.rs`): groups (`and`/`or`) over whitelisted
 * conditions. The server re-validates everything — these helpers exist to
 * keep the builder UI honest and to produce typed payloads.
 */

export type FilterField =
  | "status"
  | "priority"
  | "assignee_id"
  | "reporter_id"
  | "label_id"
  | "due_date"
  | "deadline"
  | "created_at"
  | "title"
  | "description"
  | "overdue";

export type FilterOperator =
  | "in"
  | "not_in"
  | "is"
  | "is_not"
  | "is_empty"
  | "is_not_empty"
  | "has_any"
  | "has_none"
  | "on_or_after"
  | "on_or_before"
  | "between"
  | "contains"
  | "not_contains";

export type FilterGroupOp = "and" | "or";

export interface FilterCondition {
  kind: "condition";
  field: FilterField;
  operator: FilterOperator;
  value: string[] | string | boolean | null;
}

export interface FilterGroup {
  kind: "group";
  op: FilterGroupOp;
  children: FilterNode[];
}

export type FilterNode = FilterGroup | FilterCondition;

/** Field kind drives the operator list and value editor in the builder UI. */
export type FieldKind = "enum" | "user" | "date" | "text" | "bool" | "label";

export const FIELD_TYPE: Record<FilterField, FieldKind> = {
  status: "enum",
  priority: "enum",
  assignee_id: "user",
  reporter_id: "user",
  label_id: "label",
  due_date: "date",
  deadline: "date",
  created_at: "date",
  title: "text",
  description: "text",
  overdue: "bool",
};

export const OPERATORS_BY_KIND: Record<FieldKind, FilterOperator[]> = {
  enum: ["in", "not_in"],
  user: ["is", "is_not", "is_empty", "is_not_empty"],
  label: ["has_any", "has_none"],
  date: ["between", "on_or_after", "on_or_before", "is_empty", "is_not_empty"],
  text: ["contains", "not_contains"],
  bool: ["is"],
};

/** Operators valid for a field, in display order. */
export function operatorsFor(field: FilterField): FilterOperator[] {
  return OPERATORS_BY_KIND[FIELD_TYPE[field]];
}

/** A single leaf condition with default operator/value for its field. */
export function makeCondition(field: FilterField): FilterCondition {
  const kind = FIELD_TYPE[field];
  const operator = OPERATORS_BY_KIND[kind][0] ?? "is";
  const value = defaultFor(kind);
  return { kind: "condition", field, operator, value };
}

function defaultFor(type: string): FilterCondition["value"] {
  switch (type) {
    case "enum":
      return [];
    case "user":
    case "text":
      return "";
    case "date":
      return [];
    case "bool":
      return true;
    default:
      return null;
  }
}

/** The empty starter tree: one AND group with a single condition. */
export function emptyFilter(): FilterGroup {
  return {
    kind: "group",
    op: "and",
    children: [makeCondition("status")],
  };
}

/** Structural validation mirroring the backend limits (fail fast client-side). */
export function countNodes(node: FilterNode): number {
  if (node.kind === "condition") return 1;
  return 1 + node.children.reduce((sum, c) => sum + countNodes(c), 0);
}

export function isFilterUsable(node: FilterNode): boolean {
  if (countNodes(node) > 50) return false;
  return validateNode(node) === null;
}

function validateNode(node: FilterNode): string | null {
  if (node.kind === "group") {
    if (node.children.length === 0) return "empty group";
    for (const child of node.children) {
      const err = validateNode(child);
      if (err) return err;
    }
    return null;
  }
  const type = FIELD_TYPE[node.field];
  if (node.operator === "in" || node.operator === "not_in" || node.operator === "has_any" || node.operator === "has_none") {
    const values = Array.isArray(node.value) ? node.value : [];
    return values.length > 0 ? null : "missing values";
  }
  if (node.operator === "is_empty" || node.operator === "is_not_empty") return null;
  if (node.operator === "is" && type === "bool") return typeof node.value === "boolean" ? null : "missing bool";
  if (node.operator === "between") {
    const v = Array.isArray(node.value) ? node.value : [];
    return v.length === 2 && v.every(Boolean) ? null : "missing range";
  }
  const v = typeof node.value === "string" ? node.value.trim() : "";
  return v.length > 0 ? null : "missing value";
}

/**
 * Test Run dialog (Increment 19): validate or simulate a rule definition
 * against a typed sample, with the real backend evaluator. The result view
 * renders the per-node condition trace, the planned (never executed) action
 * sequence, warnings, and structured validation errors. The backend owns
 * side-effect isolation; this UI only reflects the `executed: false` result.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FlaskConical, Check, X, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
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
import { ApiError } from "@/api/client";
import {
  rulesApi,
  triggerNamespace,
  type DryRunResult,
  type DryRunSample,
  type DryRunTrace,
  type RuleAction,
  type RuleCondition,
  type RuleTrigger,
} from "@/api/rules";
import { fieldsForNamespace } from "@/components/app/RuleConditionBuilder";

interface Props {
  teamId: string;
  /** Draft definition (editor) — takes precedence over saved rule. */
  draft?: {
    trigger_type: RuleTrigger;
    condition: RuleCondition | null;
    actions: RuleAction[];
  };
  /** Saved rule id (detail view). */
  ruleId?: string;
  onClose: () => void;
}

export default function RuleDryRunDialog({ teamId, draft, ruleId, onClose }: Props) {
  const { t } = useTranslation("automations");
  const [mode, setMode] = useState<"validate" | "simulate">("simulate");
  const [sample, setSample] = useState<DryRunSample>({ fields: {} });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DryRunResult | null>(null);

  const namespace = triggerNamespace(draft?.trigger_type ?? "task_status_changed");
  const registry = fieldsForNamespace(namespace);

  const setField = (key: string, value: string) => {
    setSample((prev) => ({
      fields: { ...prev.fields, [key]: value === "" ? null : value },
    }));
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      if (draft) {
        setResult(
          await rulesApi.dryRunDraft(teamId, {
            trigger_type: draft.trigger_type,
            condition: draft.condition ?? { field: registry[0]?.key ?? "", op: "EQ", value: null },
            actions: draft.actions,
            mode,
            sample: mode === "simulate" ? sample : undefined,
          }),
        );
      } else if (ruleId) {
        setResult(
          await rulesApi.dryRunSaved(ruleId, {
            mode,
            sample: mode === "simulate" ? sample : undefined,
          }),
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto" data-testid="dry-run-dialog">
        <DialogHeader>
          <DialogTitle>
            <FlaskConical className="me-1 inline h-4 w-4" /> {t("dryRun.title")}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid gap-1.5">
            <Label htmlFor="dry-run-mode">{t("dryRun.mode")}</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as "validate" | "simulate")}>
              <SelectTrigger id="dry-run-mode" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="validate">{t("dryRun.modeValidate")}</SelectItem>
                <SelectItem value="simulate">{t("dryRun.modeSimulate")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {mode === "simulate" ? (
            <div className="grid gap-1.5" data-testid="dry-run-sample">
              <Label>{t("dryRun.sampleTitle")}</Label>
              {registry.map((field) => (
                <div key={field.key} className="flex items-center gap-2">
                  <span className="w-52 shrink-0 text-xs text-muted-foreground">
                    {t(`fields.${field.key}`)}
                  </span>
                  <Input
                    className="h-8"
                    dir="auto"
                    aria-label={t(`fields.${field.key}`)}
                    placeholder={t("dryRun.samplePlaceholder")}
                    value={sample.fields[field.key] ?? ""}
                    onChange={(e) => setField(field.key, e.target.value)}
                  />
                </div>
              ))}
              <p className="text-xs text-muted-foreground">{t("dryRun.sampleHint")}</p>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="rounded-sg border border-destructive/40 bg-destructive/10 p-2.5 text-sm text-destructive">
              {error}
            </p>
          ) : null}

          {result ? <DryRunResultView result={result} /> : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("done")}</Button>
          <Button onClick={() => void run()} disabled={busy} data-testid="dry-run-run">
            {busy ? t("dryRun.running") : t("dryRun.run")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DryRunResultView({ result }: { result: DryRunResult }) {
  const { t } = useTranslation("automations");
  return (
    <div className="space-y-3 rounded-sg border border-border/70 p-3" data-testid="dry-run-result">
      {!result.valid ? (
        <div className="space-y-1">
          <p className="flex items-center gap-1.5 text-sm font-medium text-destructive">
            <X className="h-4 w-4" /> {t("dryRun.invalid")}
          </p>
          {result.errors.map((e, i) => (
            <p key={i} className="text-xs text-destructive">
              {e.field}: {e.message}
            </p>
          ))}
        </div>
      ) : result.mode === "validate" ? (
        <p className="flex items-center gap-1.5 text-sm font-medium text-emerald-600">
          <Check className="h-4 w-4" /> {t("dryRun.validDefinition")}
        </p>
      ) : (
        <p className="flex items-center gap-1.5 text-sm font-medium">
          {result.matched ? (
            <>
              <Check className="h-4 w-4 text-emerald-600" /> {t("dryRun.matched")}
            </>
          ) : (
            <>
              <X className="h-4 w-4 text-muted-foreground" /> {t("dryRun.notMatched")}
            </>
          )}
        </p>
      )}

      {result.trace ? <TraceNode node={result.trace} depth={0} /> : null}

      {result.mode === "simulate" && result.valid ? (
        <section>
          <p className="text-sm font-medium">{t("dryRun.plannedActions")}</p>
          <ol className="mt-1 space-y-1">
            {result.planned_actions.map((action) => (
              <li key={action.index} className="flex items-center gap-2 text-xs">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-2xs">
                  {action.index + 1}
                </span>
                {t(`actionTypes.${action.action_type}`)}
                <span className="ms-auto text-muted-foreground">{t("dryRun.plannedOnly")}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {result.warnings.length > 0 ? (
        <section data-testid="dry-run-warnings">
          {result.warnings.map((w, i) => (
            <p key={i} className="flex items-start gap-1.5 text-xs text-amber-600">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {w}
            </p>
          ))}
        </section>
      ) : null}

      <p className="text-xs text-muted-foreground" data-testid="dry-run-isolation">
        {t("dryRun.isolationNote")}
      </p>
    </div>
  );
}

function TraceNode({ node, depth }: { node: DryRunTrace; depth: number }) {
  const { t } = useTranslation("automations");
  return (
    <div style={{ marginInlineStart: `${depth * 12}px` }} data-testid={`trace-${node.kind}-${depth}`}>
      <div className="flex items-center gap-1.5 text-xs">
        <span
          className={`font-medium ${node.result ? "text-emerald-600" : "text-muted-foreground"}`}
        >
          {t(`dryRun.traceKinds.${node.kind}`)}
        </span>
        {node.kind === "compare" ? (
          <>
            <span className="text-muted-foreground">
              {t(`fields.${node.field}`)} {t(`ops.${node.op}`)}
            </span>
            <code className="max-w-32 truncate">
              {node.operand ?? ((node.values ?? []).join(", ") || "—")}
            </code>
            <span className="text-muted-foreground">=</span>
            <code className="max-w-32 truncate">{node.context ?? t("condition.null")}</code>
          </>
        ) : null}
        <Badge2 result={node.result} />
      </div>
      {node.children?.map((child, i) => (
        <TraceNode key={i} node={child} depth={depth + 1} />
      ))}
      {node.child ? <TraceNode node={node.child} depth={depth + 1} /> : null}
    </div>
  );
}

function Badge2({ result }: { result: boolean }) {
  const { t } = useTranslation("automations");
  return (
    <span
      className={`ms-auto rounded px-1.5 py-0.5 text-2xs ${
        result ? "bg-emerald-600/10 text-emerald-600" : "bg-muted text-muted-foreground"
      }`}
    >
      {result ? t("dryRun.true") : t("dryRun.false")}
    </span>
  );
}

/**
 * Visual editor for the rules action list (declaration order = execution
 * order, max 5). Shapes mirror the backend's typed action model
 * (docs/rules-engine.md): add_comment, send_notification, send_message.
 *
 * Namespace awareness mirrors the server's authoring gate: on integration
 * (taskless) rules, `add_comment` and selector-based notification recipients
 * are not offered — the backend rejects them with 422.
 */

import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, MessageSquare, Plus, Bell, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { RuleAction } from "@/api/rules";

const textareaClass =
  "flex min-h-20 w-full rounded-sg border border-input bg-card px-3 py-2 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50";

/** Server-side limits (rules::limits). */
export const ACTIONS_MAX = 5;
export const ACTION_BODY_MAX_CHARS = 2000;
export const NOTIFICATION_USERS_MAX = 10;

export type ActionType = "add_comment" | "send_notification" | "send_message";

export function actionType(action: RuleAction): ActionType {
  if ("body" in action) return "add_comment";
  if ("recipients" in action) return "send_notification";
  return "send_message";
}

export function newAction(type: ActionType): RuleAction {
  switch (type) {
    case "add_comment":
      return { body: "" };
    case "send_notification":
      return { recipients: { selectors: [], users: [] } };
    case "send_message":
      return {
        message: { connection_ref: "", destination_ref: "", format: "plain_text", body: "" },
      };
  }
}

/** Actions the current namespace allows (mirrors validate_taskless_actions). */
export function allowedActionTypes(namespace: "task" | "integration"): ActionType[] {
  return namespace === "task"
    ? ["add_comment", "send_notification", "send_message"]
    : ["send_notification", "send_message"];
}

interface Props {
  namespace: "task" | "integration";
  actions: RuleAction[];
  onChange: (next: RuleAction[]) => void;
}

export default function RuleActionsBuilder({ namespace, actions, onChange }: Props) {
  const { t } = useTranslation("automations");
  const allowed = allowedActionTypes(namespace);
  const canAdd = actions.length < ACTIONS_MAX;

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= actions.length) return;
    const moving = actions[index];
    const displaced = actions[target];
    if (!moving || !displaced) return;
    const next = [...actions];
    next[index] = displaced;
    next[target] = moving;
    onChange(next);
  };

  return (
    <div className="space-y-2" data-testid="actions-builder">
      {actions.map((action, i) => (
        <ActionCard
          key={i}
          index={i}
          total={actions.length}
          namespace={namespace}
          action={action}
          onChange={(next) => {
            if (next === null) {
              onChange(actions.filter((_, j) => j !== i));
            } else {
              const copy = [...actions];
              copy[i] = next;
              onChange(copy);
            }
          }}
          onMove={(delta) => move(i, delta)}
        />
      ))}
      {canAdd ? (
        <div className="flex flex-wrap gap-1.5" data-testid="actions-add">
          {allowed.map((type) => (
            <Button
              key={type}
              type="button"
              variant="outline"
              size="sm"
              disabled={actions.length >= ACTIONS_MAX}
              onClick={() => onChange([...actions, newAction(type)])}
            >
              <Plus className="h-3.5 w-3.5" /> {t(`actionTypes.${type}`)}
            </Button>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("actions.limitReached")}</p>
      )}
    </div>
  );
}

function ActionCard({
  index,
  total,
  namespace,
  action,
  onChange,
  onMove,
}: {
  index: number;
  total: number;
  namespace: "task" | "integration";
  action: RuleAction;
  onChange: (next: RuleAction | null) => void;
  onMove: (delta: number) => void;
}) {
  const { t } = useTranslation("automations");
  const type = actionType(action);

  return (
    <div className="rounded-sg border border-border/70 p-2.5 space-y-2" data-testid={`action-card-${index}`}>
      <div className="flex items-center gap-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-xs font-medium">
          {index + 1}
        </span>
        {type === "add_comment" ? (
          <MessageSquare className="h-4 w-4 text-muted-foreground" />
        ) : type === "send_notification" ? (
          <Bell className="h-4 w-4 text-muted-foreground" />
        ) : (
          <Send className="h-4 w-4 text-muted-foreground" />
        )}
        <span className="text-sm font-medium">{t(`actionTypes.${type}`)}</span>
        <div className="ms-auto flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={index === 0}
            aria-label={t("actions.moveUp")}
            onClick={() => onMove(-1)}
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={index === total - 1}
            aria-label={t("actions.moveDown")}
            onClick={() => onMove(1)}
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label={t("actions.remove")}
            data-testid={`action-remove-${index}`}
            onClick={() => onChange(null)}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      <ActionFields namespace={namespace} action={action} onChange={onChange} />
    </div>
  );
}

function ActionFields({
  namespace,
  action,
  onChange,
}: {
  namespace: "task" | "integration";
  action: RuleAction;
  onChange: (next: RuleAction | null) => void;
}) {
  const { t } = useTranslation("automations");

  if ("body" in action) {
    return (
      <div className="space-y-1">
        <textarea
          className={textareaClass}
          value={action.body}
          maxLength={ACTION_BODY_MAX_CHARS}
          dir="auto"
          placeholder={t("actions.commentPlaceholder")}
          aria-label={t("actions.commentBody")}
          data-testid="action-comment-body"
          onChange={(e) => onChange({ body: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          {action.body.length}/{ACTION_BODY_MAX_CHARS}
        </p>
      </div>
    );
  }

  if ("recipients" in action) {
    const selectors = action.recipients.selectors;
    const users = action.recipients.users;
    const toggleSelector = (selector: string) => {
      const next = selectors.includes(selector)
        ? selectors.filter((s) => s !== selector)
        : [...selectors, selector];
      onChange({ recipients: { selectors: next, users } });
    };
    return (
      <div className="space-y-2">
        {namespace === "task" ? (
          <div className="flex flex-wrap gap-4">
            {["assignee", "reporter"].map((selector) => (
              <div key={selector} className="flex items-center gap-1.5">
                <Checkbox
                  id={`selector-${selector}`}
                  checked={selectors.includes(selector)}
                  onCheckedChange={() => toggleSelector(selector)}
                />
                <Label htmlFor={`selector-${selector}`} className="text-sm">
                  {t(`selectors.${selector}`)}
                </Label>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t("actions.tasklessRecipientsHint")}</p>
        )}
        <Input
          dir="ltr"
          placeholder={t("actions.usersPlaceholder")}
          aria-label={t("actions.explicitUsers")}
          data-testid="action-notification-users"
          value={users.join(", ")}
          onChange={(e) => {
            const next = e.target.value
              .split(",")
              .map((v) => v.trim())
              .filter((v) => v.length > 0);
            onChange({ recipients: { selectors, users: next } });
          }}
        />
        <p className="text-xs text-muted-foreground">
          {users.length}/{NOTIFICATION_USERS_MAX}
        </p>
      </div>
    );
  }

  const message = action.message;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-1.5">
        <Input
          dir="ltr"
          className="w-44"
          placeholder={t("actions.connectionRef")}
          aria-label={t("actions.connectionRef")}
          maxLength={64}
          value={message.connection_ref}
          onChange={(e) => onChange({ message: { ...message, connection_ref: e.target.value } })}
        />
        <Input
          dir="ltr"
          className="w-44"
          placeholder={t("actions.destinationRef")}
          aria-label={t("actions.destinationRef")}
          maxLength={64}
          value={message.destination_ref}
          onChange={(e) => onChange({ message: { ...message, destination_ref: e.target.value } })}
        />
        <Select
          value={message.format}
          onValueChange={(format) =>
            onChange({
              message: { ...message, format: format as "plain_text" | "markdown_like" },
            })
          }
        >
          <SelectTrigger className="h-9 w-44" aria-label={t("actions.format")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="plain_text">{t("formats.plain_text")}</SelectItem>
            <SelectItem value="markdown_like">{t("formats.markdown_like")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <textarea
        className={textareaClass}
        value={message.body}
        maxLength={ACTION_BODY_MAX_CHARS}
        dir="auto"
        placeholder={t("actions.messagePlaceholder")}
        aria-label={t("actions.messageBody")}
        onChange={(e) => onChange({ message: { ...message, body: e.target.value } })}
      />
    </div>
  );
}

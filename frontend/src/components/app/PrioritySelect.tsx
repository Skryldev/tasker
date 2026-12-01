import { useTranslation } from "react-i18next";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PRIORITIES, priorityKey, type Priority } from "@/lib/utils";
import { PRIORITY_META } from "@/lib/priority-meta";
import { cn } from "@/lib/utils";

/**
 * The priority picker used by the task dialog.
 *
 * Every rendered string comes from the active locale (`tasks:priority.*`):
 * the option rows show exactly one language — the selector never mixes the
 * Persian and English guidance the way a hardcoded bilingual row would.
 * The trigger shows only the icon and the localized label so the closed
 * control keeps a single-line height; the full localized description lives
 * in the dropdown rows.
 */
export function PrioritySelect({
  id,
  value,
  onValueChange,
}: {
  id?: string;
  value: Priority;
  onValueChange: (value: Priority) => void;
}) {
  const { t } = useTranslation("tasks");
  return (
    <Select value={value} onValueChange={(v) => onValueChange(v as Priority)}>
      <SelectTrigger id={id} data-testid="task-priority-trigger">
        {/* Explicit trigger content: icon + one-line localized label, never the
            two-line option block (which would balloon the closed control). */}
        <SelectValue aria-label={t("dialog.fields.priority")}>
          <span className="flex items-center gap-2">
            {(() => {
              const meta = PRIORITY_META[value];
              return (
                <meta.icon
                  className={cn("h-4 w-4 shrink-0", meta.color)}
                  aria-hidden
                />
              );
            })()}
            <span className="truncate">{t(priorityKey(value))}</span>
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {PRIORITIES.map((p) => {
          const meta = PRIORITY_META[p];
          const descriptionId = `priority-desc-${p}`;
          return (
            <SelectItem key={p} value={p} aria-describedby={descriptionId}>
              <span className="flex items-center gap-2">
                <meta.icon
                  className={cn("h-4 w-4 shrink-0", meta.color)}
                  aria-hidden
                />
                <span className="flex min-w-0 flex-col items-start">
                  <span className="text-sm font-medium leading-tight">
                    {t(priorityKey(p))}
                  </span>
                  <span
                    id={descriptionId}
                    className="line-clamp-2 text-start text-xs font-normal text-muted-foreground"
                  >
                    {t(`priorityDescription.${p}`)}
                  </span>
                </span>
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

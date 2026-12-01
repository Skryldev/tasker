import type { ReactNode } from "react";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import { Label } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * Shared layout and visual primitives for the Tasker Settings experience.
 *
 * Design principles:
 * - Single visual hierarchy (h1 page -> h2 section -> h3 group -> xs label).
 * - Flat hairline containers (`rounded-lg border-border/80 bg-card/50`) with no
 *   nested card bloat.
 * - Logical CSS properties (`ps-`, `pe-`, `ms-`, `me-`, `text-start`) throughout
 *   so RTL (Persian) and LTR (English/French) render identically in reverse.
 */

export function SettingsSection({
  id,
  headingId,
  ariaLabel,
  className,
  children,
}: {
  id: string;
  headingId?: string;
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      aria-label={headingId ? undefined : ariaLabel}
      className={cn(
        "scroll-mt-20 border-t border-border/70 pt-9 first:border-t-0 first:pt-0 lg:scroll-mt-6",
        className,
      )}
    >
      <div className="space-y-5">{children}</div>
    </section>
  );
}

export function SettingsSectionHeader({
  id,
  title,
  description,
  icon,
  badge,
  actions,
  className,
}: {
  id?: string;
  title: string;
  description?: string;
  icon?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4", className)}>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          {icon ? (
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted/70 text-muted-foreground [&_svg]:h-3.5 [&_svg]:w-3.5" aria-hidden>
              {icon}
            </span>
          ) : null}
          <h2
            id={id}
            className="text-base font-semibold tracking-[var(--tracking-heading)] text-foreground"
          >
            {title}
          </h2>
          {badge}
        </div>
        {description ? (
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function SettingsGroup({
  title,
  description,
  icon,
  badge,
  action,
  footer,
  className,
  contentClassName,
  divided = false,
  tone = "default",
  children,
  ...rest
}: {
  title?: string;
  description?: string;
  icon?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  footer?: ReactNode;
  className?: string;
  contentClassName?: string;
  divided?: boolean;
  tone?: "default" | "danger";
  children: ReactNode;
  "data-testid"?: string;
  "aria-label"?: string;
}) {
  const hasHeader = Boolean(title || description || action || badge);
  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border bg-card/50",
        tone === "danger" ? "border-destructive/35 bg-destructive/[0.02]" : "border-border/80",
        className,
      )}
      {...rest}
    >
      {hasHeader ? (
        <div
          className={cn(
            "flex flex-col gap-2 border-b px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5",
            tone === "danger" ? "border-destructive/20 bg-destructive/[0.04]" : "border-border/70 bg-muted/25",
          )}
        >
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              {icon ? (
                <span className="text-muted-foreground [&_svg]:h-4 [&_svg]:w-4" aria-hidden>
                  {icon}
                </span>
              ) : null}
              {title ? (
                <h3 className="text-sm font-medium text-foreground">{title}</h3>
              ) : null}
              {badge}
            </div>
            {description ? (
              <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
            ) : null}
          </div>
          {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
        </div>
      ) : null}
      <div className={cn(divided && "divide-y divide-border/70", contentClassName)}>
        {children}
      </div>
      {footer ? (
        <div className="border-t border-border/70 bg-muted/25 px-4 py-3 sm:px-5">
          {footer}
        </div>
      ) : null}
    </div>
  );
}

export function SettingsField({
  id,
  label,
  hint,
  error,
  badge,
  meta,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error?: string | null;
  badge?: ReactNode;
  meta?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Label htmlFor={id} className="text-xs font-medium text-foreground">
            {label}
          </Label>
          {badge}
        </div>
        {meta ? <span className="text-2xs tabular-nums text-muted-foreground">{meta}</span> : null}
      </div>
      {children}
      {error ? (
        <p className="flex items-center gap-1.5 text-2xs text-destructive" role="alert">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p className="text-2xs leading-relaxed text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

const STATUS_STYLES: Record<StatusTone, { pill: string; dot: string }> = {
  success: {
    pill: "border-success/35 bg-success/10 text-success",
    dot: "bg-success",
  },
  warning: {
    pill: "border-warning/40 bg-warning/10 text-warning",
    dot: "bg-warning",
  },
  danger: {
    pill: "border-destructive/35 bg-destructive/10 text-destructive",
    dot: "bg-destructive",
  },
  info: {
    pill: "border-primary/30 bg-primary/10 text-primary",
    dot: "bg-primary",
  },
  neutral: {
    pill: "border-border bg-muted/60 text-muted-foreground",
    dot: "bg-muted-foreground/70",
  },
};

export function SettingsStatusBadge({
  tone = "neutral",
  icon,
  children,
  className,
  "data-testid": testId,
}: {
  tone?: StatusTone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
}) {
  const style = STATUS_STYLES[tone];
  return (
    <span
      data-testid={testId}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs font-medium leading-4",
        style.pill,
        className,
      )}
    >
      {icon ? (
        <span className="[&_svg]:h-3 [&_svg]:w-3" aria-hidden>
          {icon}
        </span>
      ) : (
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", style.dot)} aria-hidden />
      )}
      <span>{children}</span>
    </span>
  );
}

export function SettingsSaveBar({
  dirty,
  pending,
  disabled,
  saveLabel,
  savingLabel,
  discardLabel,
  dirtyMessage,
  cleanMessage,
  onDiscard,
  saveTestId,
}: {
  dirty: boolean;
  pending: boolean;
  disabled?: boolean;
  saveLabel: string;
  savingLabel: string;
  discardLabel?: string;
  dirtyMessage: string;
  cleanMessage: string;
  onDiscard?: () => void;
  saveTestId?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground" aria-live="polite">
        {dirty ? (
          <>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
            <span className="font-medium text-foreground">{dirtyMessage}</span>
          </>
        ) : (
          <>
            <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden />
            <span>{cleanMessage}</span>
          </>
        )}
      </div>
      <div className="flex items-center gap-2">
        {dirty && onDiscard && discardLabel ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onDiscard}
            disabled={pending}
          >
            {discardLabel}
          </Button>
        ) : null}
        <Button
          type="submit"
          size="sm"
          disabled={pending || disabled}
          data-testid={saveTestId}
        >
          {pending ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              {savingLabel}
            </>
          ) : (
            saveLabel
          )}
        </Button>
      </div>
    </div>
  );
}

export function SettingsSectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="space-y-1.5">
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-3.5 w-72 max-w-full" />
      </div>
      <div className="overflow-hidden rounded-lg border border-border/80">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="flex items-center justify-between gap-4 border-b border-border/70 px-5 py-4 last:border-b-0"
          >
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-32" />
              <Skeleton className="h-3 w-56 max-w-full" />
            </div>
            <Skeleton className="h-8 w-28" />
          </div>
        ))}
      </div>
    </div>
  );
}

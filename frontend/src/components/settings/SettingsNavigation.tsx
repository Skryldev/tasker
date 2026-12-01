import { useEffect, useRef } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SettingsNavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  group: "personal" | "admin";
  badge?: string;
}

/**
 * Responsive Settings navigation:
 * - Desktop (`lg:`): sticky vertical rail with subtle section grouping, crisp
 *   start indicator bar, and Up/Down/Home/End keyboard navigation.
 * - Tablet & mobile (`< lg`): sticky horizontal pill strip with automatic
 *   active-pill scroll-into-view and direction-aware Left/Right keyboard navigation.
 */
export function SettingsDesktopNav({
  items,
  activeId,
  onSelect,
  ariaLabel,
  personalGroupLabel,
  adminGroupLabel,
}: {
  items: SettingsNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  ariaLabel: string;
  personalGroupLabel: string;
  adminGroupLabel: string;
}) {
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const personal = items.filter((item) => item.group === "personal");
  const admin = items.filter((item) => item.group === "admin");

  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    let nextIndex: number | null = null;
    if (e.key === "ArrowDown") nextIndex = (index + 1) % items.length;
    else if (e.key === "ArrowUp") nextIndex = (index - 1 + items.length) % items.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = items.length - 1;
    if (nextIndex === null) return;
    e.preventDefault();
    const target = items[nextIndex];
    if (target) {
      buttonRefs.current[target.id]?.focus();
      onSelect(target.id);
    }
  };

  const renderGroup = (groupItems: SettingsNavItem[], groupLabel: string, indexOffset: number) => (
    <div className="space-y-1">
      <p className="px-2.5 pb-1 text-2xs font-medium uppercase tracking-wider text-muted-foreground/80">
        {groupLabel}
      </p>
      <ul className="flex flex-col gap-0.5">
        {groupItems.map((item, idx) => {
          const active = activeId === item.id;
          const Icon = item.icon;
          return (
            <li key={item.id}>
              <button
                ref={(el) => {
                  buttonRefs.current[item.id] = el;
                }}
                type="button"
                onClick={() => onSelect(item.id)}
                onKeyDown={(e) => onKeyDown(e, indexOffset + idx)}
                aria-current={active ? "location" : undefined}
                data-testid={`settings-nav-${item.id}`}
                className={cn(
                  "relative flex h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 text-sm transition-colors duration-100",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-primary/[0.09] font-medium text-foreground before:absolute before:inset-y-1.5 before:start-0 before:w-0.5 before:rounded-full before:bg-primary"
                    : "text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon
                    className={cn(
                      "h-4 w-4 shrink-0 transition-colors",
                      active ? "text-primary" : "text-muted-foreground",
                    )}
                    aria-hidden
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge ? (
                  <span className="shrink-0 rounded-full border border-border/80 bg-muted/60 px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );

  return (
    <nav aria-label={ariaLabel} className="hidden w-52 shrink-0 lg:block">
      <div className="sticky top-6 space-y-5">
        {renderGroup(personal, personalGroupLabel, 0)}
        {admin.length > 0 ? renderGroup(admin, adminGroupLabel, personal.length) : null}
      </div>
    </nav>
  );
}

export function SettingsMobileNav({
  items,
  activeId,
  onSelect,
  ariaLabel,
}: {
  items: SettingsNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  ariaLabel: string;
}) {
  const pillRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    const el = pillRefs.current[activeId];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "auto", inline: "nearest", block: "nearest" });
    }
  }, [activeId]);

  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    const isRtl = document.documentElement.dir === "rtl";
    let nextIndex: number | null = null;
    if (e.key === "ArrowRight") {
      nextIndex = isRtl
        ? (index - 1 + items.length) % items.length
        : (index + 1) % items.length;
    } else if (e.key === "ArrowLeft") {
      nextIndex = isRtl
        ? (index + 1) % items.length
        : (index - 1 + items.length) % items.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = items.length - 1;
    }
    if (nextIndex === null) return;
    e.preventDefault();
    const target = items[nextIndex];
    if (target) {
      pillRefs.current[target.id]?.focus();
      onSelect(target.id);
    }
  };

  return (
    <nav
      aria-label={ariaLabel}
      data-testid="settings-mobile-nav"
      className="sticky top-0 z-20 -mx-4 mb-6 border-b border-border/70 bg-background/95 px-4 py-2 backdrop-blur-sm sm:-mx-6 sm:px-6 lg:hidden"
    >
      <ul className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin">
        {items.map((item, idx) => {
          const active = activeId === item.id;
          const Icon = item.icon;
          return (
            <li key={item.id} className="shrink-0">
              <button
                ref={(el) => {
                  pillRefs.current[item.id] = el;
                }}
                type="button"
                onClick={() => onSelect(item.id)}
                onKeyDown={(e) => onKeyDown(e, idx)}
                aria-current={active ? "location" : undefined}
                data-testid={`settings-mobile-nav-${item.id}`}
                className={cn(
                  "flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium whitespace-nowrap transition-colors duration-100",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "border-primary/30 bg-primary/10 text-primary"
                    : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>{item.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

import { forwardRef, useEffect, useRef } from "react";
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
 * Integrated horizontal Settings navigation shared across all viewports.
 *
 * Design & scroll architecture invariants:
 * - Mounted as a direct child of the Settings page root inside `#main-content`
 *   so `sticky top-0` sticks reliably across the entire Settings scroll height.
 * - Never renders a second vertical sidebar — the global AppShell sidebar stays
 *   the only persistent vertical navigation.
 * - Horizontally scrollable (`overflow-x-auto`) on narrow viewports with
 *   RTL-safe horizontal reveal via `scrollBy` (never `scrollIntoView`, which
 *   propagates scrolling to ancestor scroll containers).
 * - Direction-aware Left/Right/Home/End keyboard navigation.
 */
export const SettingsNav = forwardRef<
  HTMLElement,
  {
    items: SettingsNavItem[];
    activeId: string;
    onSelect: (id: string) => void;
    ariaLabel: string;
  }
>(function SettingsNav({ items, activeId, onSelect, ariaLabel }, ref) {
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const stripRef = useRef<HTMLUListElement>(null);

  // Keep the active item visible horizontally within the nav strip on narrow
  // screens without touching vertical scroll on any ancestor.
  useEffect(() => {
    const strip = stripRef.current;
    const tab = tabRefs.current[activeId];
    if (!strip || !tab || typeof strip.scrollBy !== "function") return;
    const stripRect = strip.getBoundingClientRect();
    const tabRect = tab.getBoundingClientRect();
    if (stripRect.width === 0 || tabRect.width === 0) return;
    if (tabRect.left < stripRect.left + 8) {
      strip.scrollBy({ left: tabRect.left - stripRect.left - 8, behavior: "auto" });
    } else if (tabRect.right > stripRect.right - 8) {
      strip.scrollBy({ left: tabRect.right - stripRect.right + 8, behavior: "auto" });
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
      tabRefs.current[target.id]?.focus();
      onSelect(target.id);
    }
  };

  return (
    <nav
      ref={ref}
      aria-label={ariaLabel}
      data-testid="settings-nav"
      className="sticky top-0 z-20 border-b border-border/70 bg-background/95 backdrop-blur-sm"
    >
      <div className="mx-auto w-full max-w-4xl px-4 sm:px-6 lg:px-8">
        <ul
          ref={stripRef}
          className="flex items-center gap-1 overflow-x-auto scrollbar-thin"
        >
          {items.map((item, idx) => {
            const active = activeId === item.id;
            const Icon = item.icon;
            return (
              <li key={item.id} className="shrink-0">
                <button
                  ref={(el) => {
                    tabRefs.current[item.id] = el;
                  }}
                  type="button"
                  onClick={() => onSelect(item.id)}
                  onKeyDown={(e) => onKeyDown(e, idx)}
                  aria-current={active ? "true" : undefined}
                  data-testid={`settings-nav-${item.id}`}
                  className={cn(
                    "relative flex h-11 items-center gap-2 px-3 text-sm font-medium whitespace-nowrap transition-colors duration-100",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active
                      ? "text-foreground"
                      : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  )}
                >
                  <Icon
                    className={cn(
                      "h-4 w-4 shrink-0 transition-colors",
                      active ? "text-primary" : "text-muted-foreground",
                    )}
                    aria-hidden
                  />
                  <span>{item.label}</span>
                  {item.badge ? (
                    <span className="rounded-full border border-border/80 bg-muted/60 px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                      {item.badge}
                    </span>
                  ) : null}
                  <span
                    aria-hidden
                    className={cn(
                      "absolute inset-x-2 bottom-0 h-0.5 rounded-full transition-opacity duration-100",
                      active ? "bg-primary opacity-100" : "opacity-0",
                    )}
                  />
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
});

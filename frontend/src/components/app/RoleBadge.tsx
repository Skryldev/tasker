import { Crown, Eye, Shield, User, UserCheck, Users, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { chipTextColor, chipBackground } from "@/lib/chip-color";

/**
 * Role badge (Phase 14 WS4; contrast-fixed in Phase 15): every member row
 * renders its role as a compact pill with a distinct color + icon. Text and
 * background go through the Phase 13.5 chip-color helpers so the pair meets
 * WCAG AA in light AND dark themes (axe flagged the fixed-shade text).
 */

export interface RoleMeta {
  label: string;
  icon: LucideIcon;
  /** Badge color identity (background tint + border + text source). */
  color: string;
}

export const ROLE_META = {
  owner: { label: "Owner", icon: Crown, color: "#f59e0b" },
  admin: { label: "Admin", icon: Shield, color: "#8b5cf6" },
  manager: { label: "Manager", icon: Users, color: "#3b82f6" },
  member: { label: "Member", icon: User, color: "#64748b" },
  viewer: { label: "Viewer", icon: Eye, color: "#94a3b8" },
  guest: { label: "Guest", icon: UserCheck, color: "#14b8a6" },
} satisfies Record<string, RoleMeta>;

export function RoleBadge({ role, className }: { role: string; className?: string }) {
  const meta: RoleMeta = ROLE_META[role as keyof typeof ROLE_META] ?? ROLE_META.member;
  const dark = document.documentElement.classList.contains("dark");
  const text = chipTextColor(meta.color, dark);
  const bg = chipBackground(meta.color, dark);
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-full border px-1.5 text-2xs font-medium",
        className,
      )}
      style={{
        backgroundColor: bg,
        borderColor: `${meta.color}55`,
        color: text,
      }}
      aria-label={`Role: ${meta.label}`}
      data-testid={`role-badge-${role}`}
    >
      <meta.icon className="h-3 w-3" aria-hidden />
      {meta.label}
    </span>
  );
}

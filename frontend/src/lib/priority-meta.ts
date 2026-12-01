import { Ban, ArrowUpNarrowWide, Equal, ArrowUpWideNarrow, Flame, Siren, type LucideIcon } from "lucide-react";
import type { Priority } from "./utils";

/**
 * Priority presentation (Phase 14 WS3): per-level icon/color so every
 * priority picker teaches the scale. Names and guidance text are NOT stored
 * here — they render through the active locale (`tasks:priority.<level>`
 * and `tasks:priority.<level>.description`) so exactly one language ever
 * shows at a time; a hardcoded bilingual string in this table would leak
 * into every picker row.
 */
export interface PriorityMeta {
  icon: LucideIcon;
  color: string;
}

export const PRIORITY_META: Record<Priority, PriorityMeta> = {
  none: {
    icon: Ban,
    color: "text-muted-foreground",
  },
  low: {
    icon: ArrowUpNarrowWide,
    color: "text-priority-low",
  },
  medium: {
    icon: Equal,
    color: "text-priority-medium",
  },
  high: {
    icon: ArrowUpWideNarrow,
    color: "text-priority-high",
  },
  urgent: {
    icon: Flame,
    color: "text-priority-urgent",
  },
  critical: {
    icon: Siren,
    color: "text-priority-urgent",
  },
};

/** Global keyboard shortcuts registry (Phase 10.5 §6.2, Phase 12 additions). */
/** Shortcut rows: `action` is an i18n key in the common namespace. */
export const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: "⌘/Ctrl + K", action: "shortcuts.palette" },
  { keys: "C", action: "shortcuts.createTask" },
  { keys: "/", action: "shortcuts.focusSearch" },
  { keys: "G then T", action: "shortcuts.goTasks" },
  { keys: "G then P", action: "shortcuts.goProjects" },
  { keys: "G then G", action: "shortcuts.goGoals" },
  { keys: "G then C", action: "shortcuts.goCapacity" },
  { keys: "⌘/Ctrl + .", action: "shortcuts.toggleDetail" },
  { keys: "⌘/Ctrl + ⇧ + O", action: "shortcuts.openFullPage" },
  { keys: "⌘/Ctrl + B", action: "shortcuts.toggleSidebar" },
  { keys: "⌘/Ctrl + ,", action: "shortcuts.openSettings" },
  { keys: "?", action: "shortcuts.cheatsheet" },
  { keys: "Esc", action: "shortcuts.esc" },
];

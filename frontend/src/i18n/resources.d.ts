// Type-safe resources (Phase 15 §ADR-0024): the en JSON files are the source
// of truth; this gives t() key autocompletion across the app.
import type { common } from "../locales/en/common.json";
import type { tasks } from "../locales/en/tasks.json";
import type { settings } from "../locales/en/settings.json";
import type { errors } from "../locales/en/errors.json";
import type { notifications } from "../locales/en/notifications.json";
import type { goals } from "../locales/en/goals.json";
import type { integrations } from "../locales/en/integrations.json";
import type { automations } from "../locales/en/automations.json";
import type { search } from "../locales/en/search.json";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    resources: {
      common: typeof common;
      tasks: typeof tasks;
      settings: typeof settings;
      errors: typeof errors;
      notifications: typeof notifications;
      goals: typeof goals;
      integrations: typeof integrations;
      automations: typeof automations;
      search: typeof search;
    };
  }
}

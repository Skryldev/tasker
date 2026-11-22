import fs from "node:fs";
import path from "node:path";

/**
 * E2E i18n helpers (Phase 15 §7.3): the suite runs under `E2E_LOCALE`
 * (default en). Journeys assert through `tFor(page)` instead of raw English
 * literals, so the same journey passes in every locale. Locale resources are
 * read from the source JSON files — the same files the app bundles.
 */

export type Locale = "fa" | "en" | "fr";
const LOCALES: Locale[] = ["fa", "en", "fr"];

const cache = new Map<string, Record<string, unknown>>();
function resources(locale: string, ns: string): Record<string, unknown> {
  const key = `${locale}:${ns}`;
  let tree = cache.get(key);
  if (!tree) {
    // Playwright runs with the frontend directory as cwd (npx playwright test).
    const file = path.resolve(process.cwd(), "src", "locales", locale, `${ns}.json`);
    tree = JSON.parse(fs.readFileSync(file, "utf8"));
    cache.set(key, tree);
  }
  return tree;
}

function lookup(locale: string, key: string): string | undefined {
  // "ns:key.a.b" — or, without a namespace prefix, the default (common).
  const [ns, rest] = key.includes(":") ? key.split(":") : ["common", key];
  const tree = resources(locale, ns);
  const pathParts = rest.split(".");
  let node: unknown = tree;
  for (const part of pathParts) {
    if (node && typeof node === "object" && part in (node as Record<string, unknown>)) {
      node = (node as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return typeof node === "string" ? node : undefined;
}

/** Current E2E locale (env override; the gate in the app matches it). */
export function e2eLocale(): Locale {
  const raw = (process.env.E2E_LOCALE ?? "en").toLowerCase();
  return (LOCALES as string[]).includes(raw) ? (raw as Locale) : "en";
}

/** A translator bound to a locale: `t("nav.myTasks")`. */
export function tFor(locale: Locale) {
  return (key: string, vars?: Record<string, string | number>) => {
    const localeTry = lookup(locale, key) ?? lookup("en", key) ?? key;
    if (!vars) return localeTry;
    return Object.entries(vars).reduce(
      (acc, [k, v]) => acc.replaceAll(`{{${k}}}`, String(v)),
      localeTry,
    );
  };
}

/** The locale the given page is currently on (from <html lang>). */
export async function pageLocale(page: Page): Promise<Locale | null> {
  const lang = await page.evaluate(() => document.documentElement.lang);
  return (LOCALES as string[]).includes(lang) ? (lang as Locale) : null;
}

/**
 * Init script: pin the saved locale BEFORE the app boots (mirrors the
 * index.html bootstrap read order). Used by tests that switch locale.
 */
export const localeInitScript = (locale: Locale) =>
  `window.localStorage.setItem("tasker:locale", ${JSON.stringify(locale)});`;

import { describe, expect, it, beforeEach } from "vitest";
import {
  LOCALES,
  LOCALE_META,
  detectLocale,
  isLocale,
  localeFromPath,
  stripLocalePrefix,
  applyDocumentLocale,
} from "@/i18n/locale";

/** Isolation: every test resets the storage + document state it touches. */
function resetGlobals() {
  localStorage.removeItem("tasker:locale");
  document.documentElement.lang = "en";
  document.documentElement.dir = "ltr";
  document.documentElement.dataset.locale = "en";
}

describe("locale registry", () => {
  it("exposes exactly fa, en, fr with correct directionality", () => {
    expect([...LOCALES]).toEqual(["fa", "en", "fr"]);
    expect(LOCALE_META.fa.dir).toBe("rtl");
    expect(LOCALE_META.en.dir).toBe("ltr");
    expect(LOCALE_META.fr.dir).toBe("ltr");
  });

  it("uses the fa-IR Intl tag for Persian and fr-FR for French", () => {
    expect(LOCALE_META.fa.intl).toBe("fa-IR");
    expect(LOCALE_META.fr.intl).toBe("fr-FR");
    expect(LOCALE_META.en.intl).toBe("en");
  });
});

describe("locale detection order", () => {
  beforeEach(resetGlobals);

  it("prefers the URL segment over everything", () => {
    expect(localeFromPath("/fa/projects/1")).toBe("fa");
    expect(localeFromPath("/en/login")).toBe("en");
    expect(localeFromPath("/fr/x")).toBe("fr");
    expect(localeFromPath("/projects/1")).toBeNull();
  });

  it("strips the prefix and keeps the rest of the path", () => {
    expect(stripLocalePrefix("/fa/projects/1?team=x")).toBe("/projects/1?team=x");
    expect(stripLocalePrefix("/projects/1")).toBe("/projects/1");
  });

  it("falls back to localStorage before navigator", () => {
    localStorage.setItem("tasker:locale", "fr");
    // navigator.languages in jsdom is undefined/empty → fr wins via storage.
    expect(detectLocale()).toBe("fr");
  });

  it("falls back to en when nothing is set", () => {
    expect(detectLocale()).toBe("en");
  });

  it("rejects invalid stored values", () => {
    localStorage.setItem("tasker:locale", "de");
    expect(detectLocale()).toBe("en");
    expect(isLocale("de")).toBe(false);
  });
});

describe("document locale sync", () => {
  beforeEach(resetGlobals);

  it("applies lang/dir/data-locale for RTL Persian", () => {
    applyDocumentLocale("fa");
    expect(document.documentElement.lang).toBe("fa");
    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.dataset.locale).toBe("fa");
  });

  it("applies ltr for French", () => {
    applyDocumentLocale("fr");
    expect(document.documentElement.dir).toBe("ltr");
  });
});

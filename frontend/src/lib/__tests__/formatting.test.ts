import { describe, expect, it, afterEach } from "vitest";
import { formatNumber, timeAgo, activeIntlLocale } from "@/lib/utils";

function setLocale(locale: string) {
  document.documentElement.lang = locale;
}

describe("locale-aware formatting", () => {
  afterEach(() => setLocale("en"));

  it("activeIntlLocale maps html lang to Intl tags", () => {
    setLocale("fa");
    expect(activeIntlLocale()).toBe("fa-IR");
    setLocale("fr");
    expect(activeIntlLocale()).toBe("fr-FR");
    setLocale("en");
    expect(activeIntlLocale()).toBe("en");
  });

  it("formatNumber renders Persian digits for fa-IR counts", () => {
    setLocale("fa");
    const out = formatNumber(25);
    expect(out).toBe("۲۵");
  });

  it("formatNumber renders French grouping for fr-FR", () => {
    setLocale("fr");
    // Intl uses the narrow no-break space (U+202F) as the fr group separator.
    expect(formatNumber(12345)).toBe("12 345");
  });

  it("formatNumber keeps Latin digits for en", () => {
    setLocale("en");
    expect(formatNumber(25)).toBe("25");
  });

  it("timeAgo produces Persian relative time with Persian digits (fa)", () => {
    setLocale("fa");
    // 3 days avoids Intl.numeric=auto's special «پریروز» form.
    const threeDaysAgo = Date.now() - 3 * 86_400_000;
    const out = timeAgo(threeDaysAgo);
    expect(out).toContain("پیش");
    expect(out).toContain("۳");
  });

  it("timeAgo produces French relative time (fr)", () => {
    setLocale("fr");
    const out = timeAgo(Date.now() - 3 * 86_400_000);
    expect(out).toBe("il y a 3 jours");
  });

  it("timeAgo produces English relative time (en)", () => {
    setLocale("en");
    const out = timeAgo(Date.now() - 3 * 86_400_000);
    expect(out).toBe("3 days ago");
  });

  it("timeAgo handles null", () => {
    expect(timeAgo(null)).toBe("—");
  });
});

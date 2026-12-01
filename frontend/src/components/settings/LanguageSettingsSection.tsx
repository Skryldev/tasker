import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Info, Languages, Loader2 } from "lucide-react";
import { LOCALES, LOCALE_META, switchLocale, type Locale } from "@/i18n/locale";
import { LanguageSwitcher } from "@/i18n/LanguageSwitcher";
import {
  SettingsGroup,
  SettingsSectionHeader,
  SettingsStatusBadge,
} from "@/components/settings/SettingsPrimitives";
import { cn } from "@/lib/utils";

/**
 * Complete Language & Direction settings experience.
 *
 * Displays all supported locales (Persian RTL, English LTR, French LTR) as
 * selectable radio cards with native labels, script direction badges, and
 * regional formatting hints, alongside the quick-switch dropdown control in
 * the header. Switching persists to localStorage and navigates to the locale's
 * URL prefix via `switchLocale`.
 */
export function LanguageSettingsSection() {
  const { t, i18n } = useTranslation("settings");
  const active = ((i18n.language?.split("-")[0] ?? "en") as Locale);
  const [switchingTo, setSwitchingTo] = useState<Locale | null>(null);
  const radioRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const selectLocale = (locale: Locale) => {
    if (locale === active || switchingTo !== null) return;
    setSwitchingTo(locale);
    switchLocale(locale);
  };

  const onRadioKeyDown = (e: React.KeyboardEvent, index: number) => {
    const isRtl = document.documentElement.dir === "rtl";
    let nextIndex: number | null = null;
    if (e.key === "ArrowRight") {
      nextIndex = isRtl
        ? (index - 1 + LOCALES.length) % LOCALES.length
        : (index + 1) % LOCALES.length;
    } else if (e.key === "ArrowLeft") {
      nextIndex = isRtl
        ? (index + 1) % LOCALES.length
        : (index - 1 + LOCALES.length) % LOCALES.length;
    } else if (e.key === "ArrowDown") {
      nextIndex = (index + 1) % LOCALES.length;
    } else if (e.key === "ArrowUp") {
      nextIndex = (index - 1 + LOCALES.length) % LOCALES.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = LOCALES.length - 1;
    }
    if (nextIndex === null) return;
    e.preventDefault();
    const target = LOCALES[nextIndex];
    if (target) radioRefs.current[target]?.focus();
  };

  return (
    <div className="space-y-5">
      <SettingsSectionHeader
        id="language-heading"
        title={t("language.title")}
        description={t("language.subtitle")}
        icon={<Languages />}
        actions={<LanguageSwitcher />}
      />

      <SettingsGroup
        footer={
          <p className="flex items-center gap-2 text-2xs text-muted-foreground">
            <Info className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{t("language.persistenceNote")}</span>
          </p>
        }
      >
        <div
          role="radiogroup"
          aria-labelledby="language-heading"
          className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3 sm:p-5"
          data-testid="settings-language-group"
        >
          {LOCALES.map((locale, index) => {
            const meta = LOCALE_META[locale];
            const isSelected = locale === active;
            const isSwitching = switchingTo === locale;
            const isRtl = meta.dir === "rtl";

            return (
              <button
                ref={(el) => {
                  radioRefs.current[locale] = el;
                }}
                key={locale}
                type="button"
                role="radio"
                aria-checked={isSelected}
                disabled={switchingTo !== null}
                onClick={() => selectLocale(locale)}
                onKeyDown={(e) => onRadioKeyDown(e, index)}
                data-testid={`settings-locale-${locale}`}
                className={cn(
                  "group relative flex flex-col justify-between gap-3 rounded-lg border p-3.5 text-start transition-colors duration-150",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                  "disabled:cursor-not-allowed disabled:opacity-60",
                  isSelected
                    ? "border-primary/60 bg-primary/[0.06] ring-1 ring-primary/20"
                    : "border-border/80 bg-background/60 hover:border-border hover:bg-accent/50",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      dir="ltr"
                      className={cn(
                        "inline-flex h-5 items-center rounded border px-1.5 font-mono text-[10px] font-semibold uppercase tracking-wide",
                        isSelected
                          ? "border-primary/30 bg-primary/10 text-primary"
                          : "border-border/80 bg-muted/60 text-muted-foreground",
                      )}
                    >
                      {locale}
                    </span>
                    <span className="rounded border border-border/70 bg-muted/40 px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                      {isRtl ? t("language.directionRtl") : t("language.directionLtr")}
                    </span>
                  </div>

                  {isSwitching ? (
                    <span className="inline-flex items-center gap-1 text-2xs font-medium text-primary">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      {t("language.switching")}
                    </span>
                  ) : isSelected ? (
                    <SettingsStatusBadge tone="info" icon={<Check />}>
                      {t("language.currentLabel")}
                    </SettingsStatusBadge>
                  ) : (
                    <span
                      className="h-4 w-4 rounded-full border border-input bg-background transition-colors group-hover:border-primary/50"
                      aria-hidden
                    />
                  )}
                </div>

                <div className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span
                      lang={locale}
                      dir={meta.dir}
                      className="text-sm font-semibold text-foreground"
                    >
                      {meta.name}
                    </span>
                    <span className="text-2xs text-muted-foreground">
                      {t(`language.options.${locale}.localized`)}
                    </span>
                  </div>
                  <p className="text-2xs leading-relaxed text-muted-foreground">
                    {t(`language.options.${locale}.hint`)}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </SettingsGroup>
    </div>
  );
}

import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Languages } from "lucide-react";
import { LOCALES, LOCALE_META, switchLocale, type Locale } from "./locale";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * Language switcher (Phase 15 §6.1). Compact variant for the topbar; the
 * non-compact variant shows the active locale label in Settings headers.
 * Switching navigates to the same route under the new locale prefix (full
 * document navigation — the router basename is rebuilt) and persists to
 * localStorage.
 */
export function LanguageSwitcher({ compact = false }: { compact?: boolean }) {
  const { t, i18n } = useTranslation();
  const active = (i18n.language?.split("-")[0] ?? "en") as Locale;
  const activeMeta = LOCALE_META[active] ?? LOCALE_META.en;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={compact ? "ghost" : "outline"}
          size={compact ? "icon" : "sm"}
          aria-label={t("lang.switchAria")}
          data-testid="language-switcher"
          className={cn(compact ? "px-2" : "gap-1.5")}
        >
          <Languages className="h-4 w-4" aria-hidden />
          {compact ? null : (
            <>
              <span className="text-xs font-medium">{activeMeta.name}</span>
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>{t("lang.label")}</DropdownMenuLabel>
        {LOCALES.map((locale) => (
          <DropdownMenuItem
            key={locale}
            aria-current={locale === active || undefined}
            onSelect={() => {
              if (locale !== active) switchLocale(locale);
            }}
            className="justify-between"
            data-testid={`lang-${locale}`}
          >
            <span className="flex items-center gap-2">
              <span className="w-5 font-mono text-2xs font-semibold text-muted-foreground" aria-hidden>
                {locale.toUpperCase()}
              </span>
              <span className="truncate">{LOCALE_META[locale].name}</span>
            </span>
            {locale === active ? (
              <Check
                className="h-3.5 w-3.5 text-primary"
                aria-label={t("lang.active")}
              />
            ) : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

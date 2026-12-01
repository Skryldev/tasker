import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * IANA timezone picker backed by the browser's own registry
 * (`Intl.supportedValuesOf`). Value `"none"` represents "unset" and maps to
 * null at the API boundary.
 */
export const TIMEZONE_NONE = "none";

/** Best-effort IANA timezone reported by the user's browser, if valid. */
export function browserTimezone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.includes("/") ? tz : null;
  } catch {
    return null;
  }
}

export function TimezoneSelect({
  id,
  value,
  onChange,
  ariaInvalid,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  ariaInvalid?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation("settings");
  const zones = useMemo(() => {
    try {
      const supported = (
        Intl as unknown as { supportedValuesOf?: (key: "timeZone") => string[] }
      ).supportedValuesOf;
      return supported ? supported("timeZone") : [];
    } catch {
      return [];
    }
  }, []);

  return (
    <Select value={value || TIMEZONE_NONE} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} aria-invalid={ariaInvalid} className="w-full">
        <SelectValue placeholder={t("profile.timezonePlaceholder")} />
      </SelectTrigger>
      <SelectContent className="max-h-64">
        <SelectItem value={TIMEZONE_NONE}>
          {t("profile.timezoneNone")}
        </SelectItem>
        {zones.map((zone) => (
          <SelectItem key={zone} value={zone}>
            <span dir="ltr" className="inline-block font-mono text-xs">
              {zone}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Select value → API value ("none" → null). */
export function timezoneValue(selectValue: string): string | null {
  return selectValue === TIMEZONE_NONE ? null : selectValue;
}

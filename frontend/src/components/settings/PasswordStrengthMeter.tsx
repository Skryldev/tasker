import { useTranslation } from "react-i18next";
import { Check, Circle } from "lucide-react";
import { passwordStrength, strengthTone } from "@/lib/password-strength";
import { cn } from "@/lib/utils";

/**
 * Localized live password strength meter (advisory only — the backend policy
 * remains the enforcement boundary). Shared between Security → Change Password
 * and Admin Users → Create User.
 */
export function PasswordStrengthMeter({
  password,
  showChecklist = false,
}: {
  password: string;
  showChecklist?: boolean;
}) {
  const { t } = useTranslation("settings");
  const score = passwordStrength(password);

  const checks = showChecklist
    ? [
        { key: "len", met: password.length >= 12, label: t("security.ruleLength") },
        { key: "upper", met: /[A-Z]/.test(password), label: t("security.ruleUpper") },
        { key: "lower", met: /[a-z]/.test(password), label: t("security.ruleLower") },
        { key: "digit", met: /[0-9]/.test(password), label: t("security.ruleDigit") },
        { key: "special", met: /[^a-zA-Z0-9]/.test(password), label: t("security.ruleSpecial") },
      ]
    : [];

  return (
    <div className="space-y-2" data-testid="password-strength">
      <div className="flex items-center gap-2.5">
        <span className="flex flex-1 gap-1" aria-hidden>
          {[0, 1, 2, 3].map((i) => (
            <span
              key={i}
              className={cn(
                "h-1.5 flex-1 rounded-full transition-colors duration-150",
                i < score ? strengthTone(score) : "bg-muted",
              )}
            />
          ))}
        </span>
        <span className="shrink-0 text-2xs font-medium text-muted-foreground">
          {t(`security.strength.${score}` as const)}
        </span>
      </div>

      {showChecklist ? (
        <ul className="flex flex-wrap gap-x-3 gap-y-1">
          {checks.map((item) => (
            <li
              key={item.key}
              className={cn(
                "inline-flex items-center gap-1 text-2xs transition-colors",
                item.met ? "text-success" : "text-muted-foreground",
              )}
            >
              {item.met ? (
                <Check className="h-3 w-3 shrink-0" aria-hidden />
              ) : (
                <Circle className="h-2.5 w-2.5 shrink-0 opacity-50" aria-hidden />
              )}
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

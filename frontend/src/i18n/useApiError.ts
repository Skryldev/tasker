import { useTranslation } from "react-i18next";
import { localizedApiError } from "./errors";

/**
 * Component-level helper: returns a function that renders any thrown error
 * as a localized, user-facing string (Phase 15 §6.4 — API errors map by
 * problem `type`, never raw backend text).
 */
export function useApiErrorMessage(): (error: unknown) => string {
  const { t } = useTranslation();
  return (error: unknown) => localizedApiError(error, t);
}

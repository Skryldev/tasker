import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { KeyRound, Languages, UserRound, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "@/api/client";
import { Avatar } from "@/components/ui/avatar";
import { LanguageSettingsSection } from "@/components/settings/LanguageSettingsSection";
import { SettingsNav, type SettingsNavItem } from "@/components/settings/SettingsNavigation";
import {
  SettingsSection,
  SettingsSectionSkeleton,
  SettingsStatusBadge,
} from "@/components/settings/SettingsPrimitives";
import { useAuth } from "@/lib/auth";

/**
 * Unified Settings hub integrated with AppShell's single-scroll architecture.
 *
 * Architectural invariants:
 * - Global AppShell sidebar is the ONLY vertical sidebar in the application;
 *   Settings uses a compact sticky horizontal navigation bar directly below
 *   its header across all breakpoints.
 * - `#main-content` (AppShell) is the ONLY vertical scroll owner. Programmatic
 *   section navigation scrolls `#main-content` explicitly (`container.scrollTo`)
 *   and never invokes `scrollIntoView`, preventing document-level scroll leaks.
 * - Active section state tracks `#main-content` via a rAF-throttled passive
 *   scroll listener + ResizeObserver for lazy/dynamic sections, without ever
 *   creating history entries on manual scrolling.
 */

const AccountPage = lazy(() =>
  import("@/pages/AccountPage").then((m) => ({ default: m.AccountPage })),
);
const SecuritySettingsSection = lazy(() =>
  import("@/components/settings/SecuritySettingsSection").then((m) => ({
    default: m.SecuritySettingsSection,
  })),
);
const AdminUsersPage = lazy(() =>
  import("@/pages/AdminUsersPage").then((m) => ({ default: m.default })),
);

const SPY_SETTLE_MS = 850;
const SECTION_TOP_GAP_PX = 16;

export default function SettingsPage() {
  const { t } = useTranslation("settings");
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const isOwner = user?.instance_role === "owner";

  const navItems = useMemo<SettingsNavItem[]>(() => {
    const items: SettingsNavItem[] = [
      { id: "account", label: t("sections.account"), icon: UserRound, group: "personal" },
      { id: "language", label: t("sections.language"), icon: Languages, group: "personal" },
      { id: "security", label: t("sections.security"), icon: KeyRound, group: "personal" },
    ];
    if (isOwner) {
      items.push({
        id: "users",
        label: t("sections.users"),
        icon: Users,
        group: "admin",
        badge: t("adminUsers.ownerBadge"),
      });
    }
    return items;
  }, [isOwner, t]);

  const validIds = useMemo(() => new Set(navItems.map((item) => item.id)), [navItems]);

  const initialHash = location.hash.replace("#", "");
  const [active, setActive] = useState<string>(
    validIds.has(initialHash) ? initialHash : "account",
  );

  const navRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  // Suppresses scroll-spy briefly during programmatic smooth scroll ONLY.
  // Cleared immediately on any manual user wheel/touch/pointer interaction.
  const spyLockUntilRef = useRef(0);
  // Tracks whether the current hash change originated from `go()` so the hash
  // effect does not trigger a duplicate scroll animation.
  const clickHandledHashRef = useRef<string | null>(null);
  // Tracks whether the user has visited a hash route during this mount so
  // Browser Back returning to `/settings` (empty hash) scrolls back to top.
  const hasVisitedHashRef = useRef(Boolean(initialHash));

  /**
   * Scroll `#main-content` directly so `id` sits cleanly below the sticky
   * horizontal navigation bar. Never scrolls `window` or `documentElement`.
   */
  const scrollToSection = useCallback((id: string, instant = false): boolean => {
    const container = document.getElementById("main-content");
    if (!container) return false;

    const reduced = instant || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reduced ? "auto" : "smooth";

    if (id === "account") {
      if (typeof container.scrollTo === "function") {
        container.scrollTo({ top: 0, behavior });
      } else {
        container.scrollTop = 0;
      }
      return true;
    }

    const el = document.getElementById(id);
    if (!el) return false;

    const navHeight = navRef.current?.getBoundingClientRect().height ?? 0;
    const containerRect = container.getBoundingClientRect();
    const targetRect = el.getBoundingClientRect();
    const targetTop = Math.max(
      0,
      container.scrollTop + (targetRect.top - containerRect.top) - navHeight - SECTION_TOP_GAP_PX,
    );

    if (typeof container.scrollTo === "function") {
      container.scrollTo({ top: targetTop, behavior });
    } else {
      container.scrollTop = targetTop;
    }
    return true;
  }, []);

  /** User-initiated navigation from the horizontal Settings bar. */
  const go = useCallback(
    (id: string) => {
      if (!validIds.has(id)) return;
      setActive(id);
      spyLockUntilRef.current = performance.now() + SPY_SETTLE_MS;
      hasVisitedHashRef.current = true;
      scrollToSection(id);

      const targetHash = `#${id}`;
      if (location.hash !== targetHash) {
        clickHandledHashRef.current = targetHash;
        navigate(`${location.pathname}${location.search}${targetHash}`);
      }
    },
    [location.hash, location.pathname, location.search, navigate, scrollToSection, validIds],
  );

  // Synchronize active section & scroll position on direct deep links,
  // `/account` and `/users` redirects, and browser Back/Forward transitions.
  useEffect(() => {
    const rawHash = location.hash;
    if (clickHandledHashRef.current && clickHandledHashRef.current === rawHash) {
      clickHandledHashRef.current = null;
      return undefined;
    }
    clickHandledHashRef.current = null;

    const hash = rawHash.replace("#", "");
    if (!hash) {
      setActive("account");
      if (hasVisitedHashRef.current) {
        spyLockUntilRef.current = performance.now() + SPY_SETTLE_MS;
        scrollToSection("account");
      }
      return undefined;
    }

    if (!validIds.has(hash)) return undefined;

    hasVisitedHashRef.current = true;
    setActive(hash);
    spyLockUntilRef.current = performance.now() + SPY_SETTLE_MS;

    let attempts = 0;
    let timerId: number | null = null;
    const attemptScroll = () => {
      if (scrollToSection(hash) || attempts >= 12) return;
      attempts += 1;
      timerId = window.setTimeout(attemptScroll, 50);
    };
    timerId = window.setTimeout(attemptScroll, 30);

    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [location.hash, scrollToSection, validIds]);

  // Single rAF-throttled scroll spy attached to `#main-content` + ResizeObserver
  // so lazy-mounted sections and dynamic expansions keep active state accurate.
  useEffect(() => {
    const container = document.getElementById("main-content");
    const content = contentRef.current;
    if (!container) return undefined;

    let frameId: number | null = null;
    const ids = navItems.map((item) => item.id);

    const evaluate = () => {
      frameId = null;
      if (performance.now() < spyLockUntilRef.current) return;

      const navHeight = navRef.current?.getBoundingClientRect().height ?? 0;
      const containerRect = container.getBoundingClientRect();

      // When scrolled to the very bottom (when the container actually overflows),
      // activate the final visible section so short bottom sections highlight.
      const maxScroll = container.scrollHeight - container.clientHeight;
      if (maxScroll > 0 && maxScroll - container.scrollTop <= 24 && ids.length > 0) {
        const lastId = ids[ids.length - 1];
        if (lastId) setActive(lastId);
        return;
      }

      const threshold = containerRect.top + navHeight + SECTION_TOP_GAP_PX + 24;
      let current = ids[0] ?? "account";
      for (const id of ids) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= threshold) {
          current = id;
        }
      }
      setActive(current);
    };

    const scheduleEvaluate = () => {
      if (frameId === null) {
        frameId = window.requestAnimationFrame(evaluate);
      }
    };

    // Any direct user scroll gesture immediately releases the programmatic lock.
    const releaseLock = () => {
      spyLockUntilRef.current = 0;
    };

    container.addEventListener("scroll", scheduleEvaluate, { passive: true });
    container.addEventListener("wheel", releaseLock, { passive: true });
    container.addEventListener("touchstart", releaseLock, { passive: true });
    container.addEventListener("pointerdown", releaseLock, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (content && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleEvaluate);
      resizeObserver.observe(content);
    }

    return () => {
      container.removeEventListener("scroll", scheduleEvaluate);
      container.removeEventListener("wheel", releaseLock);
      container.removeEventListener("touchstart", releaseLock);
      container.removeEventListener("pointerdown", releaseLock);
      if (resizeObserver) resizeObserver.disconnect();
      if (frameId !== null) window.cancelAnimationFrame(frameId);
    };
  }, [navItems]);

  return (
    <div className="w-full" data-testid="settings-page">
      {/* Unified Settings header */}
      <div className="mx-auto w-full max-w-4xl px-4 pb-4 pt-5 sm:px-6 lg:px-8 lg:pt-7">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <h1 className="text-xl font-semibold tracking-[var(--tracking-heading)] text-foreground">
              {t("page.title")}
            </h1>
            <p className="text-xs text-muted-foreground">{t("page.subtitle")}</p>
          </div>

          {user ? (
            <div className="flex items-center gap-2.5 self-start rounded-lg border border-border/70 bg-card/50 px-3 py-2 sm:self-auto">
              <Avatar name={user.display_name} size="md" src={api.userAvatarUrl(user.id)} />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-medium text-foreground">
                    {user.display_name}
                  </span>
                  {isOwner ? (
                    <SettingsStatusBadge tone="info">
                      {t("page.instanceOwner")}
                    </SettingsStatusBadge>
                  ) : null}
                </div>
                <p dir="ltr" className="truncate font-mono text-2xs text-muted-foreground">
                  {user.email}
                </p>
              </div>
            </div>
          ) : null}
        </header>
      </div>

      {/* Integrated sticky horizontal Settings navigation (no second vertical sidebar) */}
      <SettingsNav
        ref={navRef}
        items={navItems}
        activeId={active}
        onSelect={go}
        ariaLabel={t("page.navAria")}
      />

      {/* Single-column content participating cleanly in `#main-content` scroll */}
      <div
        ref={contentRef}
        className="mx-auto w-full max-w-4xl space-y-9 px-4 py-6 pb-8 sm:px-6 lg:px-8"
      >
        <SettingsSection id="account" headingId="account-heading">
          <Suspense fallback={<SettingsSectionSkeleton rows={4} />}>
            <AccountPage />
          </Suspense>
        </SettingsSection>

        <SettingsSection id="language" headingId="language-heading">
          <LanguageSettingsSection />
        </SettingsSection>

        <SettingsSection id="security" headingId="security-heading">
          <Suspense fallback={<SettingsSectionSkeleton rows={3} />}>
            <SecuritySettingsSection />
          </Suspense>
        </SettingsSection>

        {isOwner ? (
          <SettingsSection id="users" headingId="users-heading">
            <Suspense fallback={<SettingsSectionSkeleton rows={4} />}>
              <AdminUsersPage />
            </Suspense>
          </SettingsSection>
        ) : null}
      </div>
    </div>
  );
}

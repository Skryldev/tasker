import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { KeyRound, Languages, UserRound, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "@/api/client";
import { Avatar } from "@/components/ui/avatar";
import { LanguageSettingsSection } from "@/components/settings/LanguageSettingsSection";
import {
  SettingsDesktopNav,
  SettingsMobileNav,
  type SettingsNavItem,
} from "@/components/settings/SettingsNavigation";
import {
  SettingsSection,
  SettingsSectionSkeleton,
  SettingsStatusBadge,
} from "@/components/settings/SettingsPrimitives";
import { useAuth } from "@/lib/auth";

/**
 * Unified Settings hub: persistent sticky navigation rail on desktop (`lg+`)
 * and sticky horizontal section strip on tablet/mobile (`< lg`), synchronized
 * with hash URLs (`/settings#account|language|security|users`) and scroll
 * position inside AppShell's `#main-content` scroll container.
 *
 * All authorized sections live in the exact same order as the navigation:
 * Account → Language → Security → Users (Owner-only).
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

function scrollSectionIntoView(id: string): boolean {
  const el = document.getElementById(id);
  if (!el) return false;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  return true;
}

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

  // Lock scroll-spy updates only during programmatic smooth scrolls (clicking
  // nav items or browser Back/Forward), never during manual user scrolling.
  const spyLockUntilRef = useRef<number>(0);

  const go = useCallback(
    (id: string) => {
      if (!validIds.has(id)) return;
      setActive(id);
      spyLockUntilRef.current = performance.now() + 750;
      scrollSectionIntoView(id);
      const targetHash = `#${id}`;
      if (location.hash !== targetHash) {
        // Push history entry so browser Back/Forward steps between sections.
        navigate(`/settings${targetHash}`);
      }
    },
    [location.hash, navigate, validIds],
  );

  // Sync active section & scroll when navigating directly to `/settings#<id>`,
  // redirected from `/account` or `/users`, or using browser Back/Forward.
  useEffect(() => {
    const hash = location.hash.replace("#", "");
    const targetId = validIds.has(hash) ? hash : "account";
    setActive(targetId);

    if (!hash || !validIds.has(hash)) return undefined;

    spyLockUntilRef.current = performance.now() + 750;

    // Lazy sections may not be in the DOM on the very first frame; retry briefly.
    let attempts = 0;
    let timerId: number | null = null;
    const attemptScroll = () => {
      if (scrollSectionIntoView(hash) || attempts >= 10) return;
      attempts += 1;
      timerId = window.setTimeout(attemptScroll, 60);
    };
    timerId = window.setTimeout(attemptScroll, 30);

    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [location.hash, validIds]);

  // Deterministic rAF scroll spy against AppShell's `#main-content` container.
  useEffect(() => {
    const container = document.getElementById("main-content");
    if (!container) return undefined;

    let frameId: number | null = null;
    const ids = navItems.map((item) => item.id);

    const evaluate = () => {
      frameId = null;
      if (performance.now() < spyLockUntilRef.current) return;

      const containerRect = container.getBoundingClientRect();
      // If scrolled virtually to the bottom, activate the last visible section.
      const remaining =
        container.scrollHeight - container.scrollTop - container.clientHeight;
      if (remaining <= 24 && ids.length > 0) {
        const lastId = ids[ids.length - 1];
        if (lastId) setActive(lastId);
        return;
      }

      // Otherwise pick the last section whose top has crossed the upper reading band.
      const threshold = containerRect.top + 120;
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

    const onScroll = () => {
      if (frameId === null) {
        frameId = window.requestAnimationFrame(evaluate);
      }
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
      if (frameId !== null) window.cancelAnimationFrame(frameId);
    };
  }, [navItems]);

  return (
    <div
      className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7"
      data-testid="settings-page"
    >
      {/* Unified Settings header */}
      <header className="mb-6 flex flex-col gap-3 border-b border-border/70 pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h1 className="text-xl font-semibold tracking-[var(--tracking-heading)] text-foreground">
            {t("page.title")}
          </h1>
          <p className="text-xs text-muted-foreground">{t("page.subtitle")}</p>
        </div>

        {user ? (
          <div className="flex items-center gap-2.5 self-start rounded-lg border border-border/70 bg-card/50 px-3 py-2 sm:self-auto">
            <Avatar
              name={user.display_name}
              size="md"
              src={api.userAvatarUrl(user.id)}
            />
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

      {/* Tablet & mobile sticky section strip */}
      <SettingsMobileNav
        items={navItems}
        activeId={active}
        onSelect={go}
        ariaLabel={t("page.navAria")}
      />

      {/* Desktop sticky sidebar + structured single-scroll content */}
      <div className="flex items-start gap-8 xl:gap-10">
        <SettingsDesktopNav
          items={navItems}
          activeId={active}
          onSelect={go}
          ariaLabel={t("page.navAria")}
          personalGroupLabel={t("page.personalGroup")}
          adminGroupLabel={t("page.adminGroup")}
        />

        <div className="min-w-0 max-w-4xl flex-1 space-y-9 pb-12">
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
    </div>
  );
}

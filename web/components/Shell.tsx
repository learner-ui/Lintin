"use client";
import guestStyles from "../features/accounts/signin-action.module.css";
import { SignOutDialog } from "../features/accounts/sign-out-dialog";

import { useBackdropDismiss } from "./use-backdrop-dismiss";
import { DailyCheckinDialog } from "./DailyCheckinDialog";

import "./mobile-navigation-material.css";

import { ShellLink as Link, ShellImage as Image, useShellPlatform } from "./ShellPlatform";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AppIcon, type AppIconName } from "./AppIcon";
import {
  DashboardScrollChromeProvider,
  useDashboardScrollChromeController,
} from "./DashboardScrollChrome";
import { DashboardTopbar, DashboardTopbarAction } from "./DashboardTopbar";
import { useLanguage } from "./LanguageProvider";
import { createShellCreditsStore, creditsUpdate, type CreditBalance } from "../features/accounts/credits";

const shellCreditsStore = createShellCreditsStore();

export function Shell({ children }: { children: ReactNode }) {
  return <DashboardScrollChromeProvider><ShellContent>{children}</ShellContent></DashboardScrollChromeProvider>;
}

function ShellContent({ children }: { children: ReactNode }) {
  const { pathname, catalogKind, back, openHotkeys, account, signIn, loadCredits, openCheckin } = useShellPlatform();
  const isEpisodeWorkspace = (pathname !== "/dashboard/episodes/upload" && /^\/dashboard\/episodes\/[^/]+$/.test(pathname))
    || /^\/dashboard\/downloads\/\d+$/.test(pathname)
    || (pathname === "/dashboard/catalog/open" && catalogKind === "episode");
  const libraryIndexRoute = [
    "/dashboard/episodes",
    "/dashboard/podcasts",
    "/dashboard/clips",
    "/dashboard/lists",
  ].includes(pathname);
  const libraryNavStyle = libraryIndexRoute ? { color: "var(--accent-primary)" } : undefined;
  const isListDetail = /^\/dashboard\/lists\/[^/]+$/.test(pathname);
  const isClipDetail = /^\/dashboard\/clips\/[^/]+$/.test(pathname);
  const isCollectionRoute = pathname.startsWith("/dashboard/collections");
  const isPodcastDetail = /^\/dashboard\/podcasts\/[^/]+$/.test(pathname)
    || (pathname === "/dashboard/catalog/open" && catalogKind === "podcast");
  const isDiscoveryPage = pathname.startsWith("/dashboard/trending/") || isCollectionRoute;
  const isAskHistory = pathname === "/dashboard/ask/history";
  const isAskQuestion = pathname === "/dashboard/ask/q";
  const isAnswerRoute = pathname.startsWith("/dashboard/answer/");
  const isSearchRoute = pathname === "/dashboard/search";
  const isCatalogOpenRoute = pathname === "/dashboard/catalog/open";
  const isSettingsRoute = pathname === "/dashboard/settings";
  const isAddContentRoute = pathname === "/dashboard/new" || pathname === "/dashboard/import" || pathname === "/dashboard/upload" || pathname === "/dashboard/episodes/upload";
  const isAskPageRoute = pathname.startsWith("/dashboard/ask");
  const isAskRoute = isAskPageRoute || isAnswerRoute;
  const { theme, setTheme, text } = useLanguage();
  const [helpOpen, setHelpOpen] = useState(false);
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [userCredits, setUserCredits] = useState<CreditBalance | null>(null);
  const effectiveCredits = loadCredits === null ? null : userCredits;
  const [demoNotice, setDemoNotice] = useState("");
  const [showPageGoTop, setShowPageGoTop] = useState(false);
  const scrollChrome = useDashboardScrollChromeController();
  const helpTriggerRef = useRef<HTMLButtonElement>(null);
  const accountTriggerRef = useRef<HTMLButtonElement>(null);
  const closeHelp = useCallback(() => {
    setHelpOpen(false);
    window.requestAnimationFrame(() => helpTriggerRef.current?.focus());
  }, []);
  const backdropDismiss = useBackdropDismiss(() => closeHelp(), true);
  const closeAccount = useCallback(() => {
    setAccountOpen(false);
    window.requestAnimationFrame(() => accountTriggerRef.current?.focus());
  }, []);
  const handleFeedback = useCallback(() => undefined, []);
  const nav: Array<{ href: string; label: string; icon: AppIconName }> = [
    { href: "/dashboard/home", label: text("首页", "Home"), icon: "home" },
    { href: "/dashboard/ask", label: text("问播客", "Ask AI"), icon: "ask" },
    { href: "/dashboard/episodes", label: text("资料库", "Library"), icon: "library" },
  ];
  const mobileNav = [
    ...nav,
    signIn
      ? { href: signIn.href, label: text("登录", "Sign In"), icon: "log-in" as AppIconName }
      : { href: "/dashboard/billing", label: text("我的", "You"), icon: "circle-user" as AppIconName },
  ];
  const creditsScope = loadCredits === null ? "signed-out" : account ? `account:${account.email}` : "web-default";
  useEffect(() => {
    if (scrollChrome.state.registered) return;
    let frameId = 0;
    const updatePageGoTop = () => {
      frameId = 0;
      const next = window.scrollY > 60;
      setShowPageGoTop((prev) => (prev === next ? prev : next));
    };
    const handleScroll = () => {
      if (frameId) return;
      frameId = window.requestAnimationFrame(updatePageGoTop);
    };
    updatePageGoTop();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      if (frameId) window.cancelAnimationFrame(frameId);
      window.removeEventListener("scroll", handleScroll);
    };
  }, [pathname, scrollChrome.state.registered]);
  useEffect(() => {
    if (loadCredits === null) {
      shellCreditsStore.abortInFlight();
      return;
    }
    const readCredits = async (signal: AbortSignal): Promise<CreditBalance | null> => {
      if (loadCredits !== undefined) return loadCredits(signal);
      const res = await fetch("/api/user/credits", { signal });
      if (!res.ok) throw new Error("Failed to load credits");
      const data = await res.json();
      return data?.credits ?? null;
    };
    void shellCreditsStore.load(creditsScope, readCredits, setUserCredits, false);

    const handleCreditsUpdated = (event: Event) => {
      const credits = creditsUpdate(event)?.credits;
      if (credits) {
        shellCreditsStore.write(creditsScope, credits);
        setUserCredits(credits);
      } else {
        shellCreditsStore.invalidate();
        void shellCreditsStore.load(creditsScope, readCredits, setUserCredits, true);
      }
    };

    window.addEventListener("pnlab:credits-updated", handleCreditsUpdated);
    return () => {
      shellCreditsStore.abortInFlight();
      window.removeEventListener("pnlab:credits-updated", handleCreditsUpdated);
    };
  }, [creditsScope, loadCredits]);
  useEffect(() => {
    const handleOpenCheckin = () => {
      setAccountOpen(false);
      if (openCheckin) { openCheckin(); return; }
      setCheckinOpen(true);
    };
    window.addEventListener("pnlab:open-checkin", handleOpenCheckin);
    return () => window.removeEventListener("pnlab:open-checkin", handleOpenCheckin);
  }, [openCheckin]);
  useEffect(() => {
    const handleOpenHelp = () => setHelpOpen(true);
    window.addEventListener("pnlab:open-help", handleOpenHelp);
    return () => window.removeEventListener("pnlab:open-help", handleOpenHelp);
  }, []);
  useEffect(() => {
    if (!helpOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeHelp();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [closeHelp, helpOpen]);
  useEffect(() => {
    if (!accountOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeAccount();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [accountOpen, closeAccount]);
  return (
    <div className={`app-shell${libraryIndexRoute ? " library-index-shell" : ""}${signIn ? ` ${guestStyles.guestShell}` : ""}`}>
      <aside className="sidebar">
        <Link className="brand" href="/dashboard/home" aria-label={text("聆听首页", "Lintin home")}>
          <Image className="brand-mark" src="/brand-mark.svg" alt="" width={32} height={32} priority />
          <span>聆听</span>
        </Link>
        <nav className="side-nav" aria-label={text("主导航", "Main navigation")}>
          {nav.map((item) => {
            const active = item.href === "/dashboard/episodes"
              ? libraryIndexRoute
              : item.href === "/dashboard/ask"
                ? isAskRoute
                : pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link key={item.href} className={active ? "nav-item active" : "nav-item"} href={item.href} style={item.href === "/dashboard/episodes" ? libraryNavStyle : undefined}>
                <span className="nav-icon"><AppIcon name={item.icon} /></span>
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="sidebar-spacer" />
        <button ref={helpTriggerRef} className="sidebar-help" type="button" onClick={() => setHelpOpen(true)} aria-expanded={helpOpen}>
          <AppIcon name="help" size={18} />{text("帮助", "Help")}
        </button>
        <div className="sidebar-bottom-divider" aria-hidden="true" />
        <div className="theme-switch" role="tablist" aria-label={text("界面主题", "Theme")}>
          <button role="tab" aria-selected={theme === "light"} className={theme === "light" ? "active" : ""} onClick={() => setTheme("light")} aria-label={text("浅色主题", "Light theme")}><AppIcon name="sun" size={16} /></button>
          <button role="tab" aria-selected={theme === "dark"} className={theme === "dark" ? "active" : ""} onClick={() => setTheme("dark")} aria-label={text("深色主题", "Dark theme")}><AppIcon name="moon-star" size={16} /></button>
          <button role="tab" aria-selected={theme === "system"} className={theme === "system" ? "active" : ""} onClick={() => setTheme("system")} aria-label={text("系统主题", "System theme")}><AppIcon name="sun-moon" size={16} /></button>
        </div>
        <div className="sidebar-account">
          {signIn && !account ? <Link className={guestStyles.sidebarSignIn} href={signIn.href} onClick={closeAccount} aria-label={text("登录或注册", "Sign in or sign up")}>
            <span className={guestStyles.signInTile}><AppIcon name="log-in" size={18} /></span>
            <span>{text("登录", "Sign In")}</span>
          </Link> : <>
          {accountOpen ? <div className="account-demo-menu" role="menu" aria-label={account ? text("账户菜单", "Account menu") : text("演示账户菜单", "Demo account menu")}>
            <button
              type="button"
              role="menuitem"
              className={`account-checkin-menuitem${effectiveCredits?.checked_in_today ? " checked" : " unchecked"}`}
              onClick={() => {
                setAccountOpen(false);
                if (openCheckin) openCheckin(); else setCheckinOpen(true);
              }}
            >
              <AppIcon name="calendar" size={16} />
              <span className="account-checkin-label">{text("今日打卡", "Daily Check-in")}</span>
              <span className={`account-checkin-badge${effectiveCredits?.checked_in_today ? " is-checked" : " is-unchecked"}`}>
                {effectiveCredits?.checked_in_today ? text("已打卡 ✓", "Done ✓") : text("待打卡", "Check-in")}
              </span>
            </button>
            <Link href="/dashboard/billing" role="menuitem" onClick={() => setAccountOpen(false)}><AppIcon name="credits" size={17} />{text("积分与签到", "Credits & Check-in")}</Link>
            <Link href="/dashboard/settings" role="menuitem" onClick={() => setAccountOpen(false)}><AppIcon name="settings" size={17} />{text("设置", "Settings")}</Link>
            <span role="separator" />
            <button type="button" role="menuitem" onClick={() => { if (account) { setAccountOpen(false); setSignOutOpen(true); return; } setDemoNotice(text("演示模式不会执行退出。", "Demo mode does not sign out.")); closeAccount(); }}><AppIcon name="logout" size={17} />{text("退出登录", "Sign Out")}</button>
          </div> : null}
          <button ref={accountTriggerRef} className={accountOpen ? "profile-chip active" : "profile-chip"} type="button" onClick={() => setAccountOpen((open) => !open)} aria-haspopup="menu" aria-expanded={accountOpen} aria-label={account ? text("打开账户菜单", "Open account menu") : text("打开演示账户菜单", "Open demo account menu")}>
            {account
              ? <span><strong>{account.email}</strong><small>{account.role === "admin" ? text("管理员", "Admin") : text("成员", "Member")}</small></span>
              : <span><strong>demo@local</strong><small>DEMO</small></span>}
            <AppIcon className="profile-chip-chevron" name={accountOpen ? "chevron-down" : "chevron-right"} size={15} />
          </button>
          </>}
        </div>
      </aside>
      {accountOpen ? <button className="account-menu-dismiss" type="button" onClick={closeAccount} aria-label={text("关闭账户菜单", "Close account menu")} /> : null}
      {demoNotice ? <div className="demo-account-notice" role="status" onAnimationEnd={() => setDemoNotice("")}>{demoNotice}</div> : null}
      {helpOpen ? (
        <div className="sidebar-help-backdrop" role="presentation" {...backdropDismiss}>
          <section
            className="sidebar-help-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sidebar-help-title"
          >
            <div className="sidebar-help-header">
              <h2 id="sidebar-help-title">{text("需要帮助？", "Need help?")}</h2>
              <button
                type="button"
                className="sidebar-help-close-btn"
                onClick={closeHelp}
                aria-label={text("关闭", "Close")}
              >
                <AppIcon name="x" size={16} />
              </button>
            </div>

            <div className="sidebar-help-section">
              <a href="https://github.com/learner-ui/Lintin/issues" target="_blank"
                rel="noopener noreferrer" className="sidebar-help-action-btn sidebar-help-email-btn">
                <AppIcon name="feedback-share" size={15} />
                <span>{text("在 GitHub 反馈问题", "Report an issue on GitHub")}</span>
              </a>
            </div>
            <p className="sidebar-help-note">
              {text("公开反馈请隐去账号、密钥和私人内容。", "Remove personal data and credentials before posting.")}
            </p>
          </section>
        </div>
      ) : null}
      <DailyCheckinDialog
        open={checkinOpen}
        onClose={() => setCheckinOpen(false)}
        onCheckinSuccess={(newCredits) => {
          shellCreditsStore.write(creditsScope, newCredits);
          setUserCredits(newCredits);
        }}
      />
      <main className={`main-stage${libraryIndexRoute ? " library-index-stage" : ""}`}>
        {scrollChrome.state.registered && !libraryIndexRoute ? <span
          className="dashboard-scroll-scrim"
          data-toolbar-docked={scrollChrome.state.toolbarDocked || undefined}
          data-visible={scrollChrome.state.scrimHeight > 0 || undefined}
          style={{ height: `${scrollChrome.state.scrimHeight}px` }}
          aria-hidden="true"
        /> : null}
        <div
          id={libraryIndexRoute ? "dashboard-container-scrollarea" : undefined}
          className={libraryIndexRoute ? "library-scrollarea" : undefined}
        >
          {libraryIndexRoute && scrollChrome.state.registered ? <span
            className="dashboard-scroll-scrim"
            data-toolbar-docked={scrollChrome.state.toolbarDocked || undefined}
            data-visible={scrollChrome.state.scrimHeight > 0 || undefined}
            style={{ height: `${scrollChrome.state.scrimHeight}px` }}
            aria-hidden="true"
          /> : null}
          <DashboardTopbar
            className={isEpisodeWorkspace ? "episode-topbar" : isDiscoveryPage ? "discovery-topbar" : isPodcastDetail ? "podcast-detail-topbar" : undefined}
            backAction={isDiscoveryPage || isEpisodeWorkspace || isAskHistory || isAskQuestion || isAnswerRoute || isPodcastDetail || isListDetail || isClipDetail || isAddContentRoute || isSearchRoute || isCatalogOpenRoute || isSettingsRoute ? {
              label: text("返回", "Back"),
              onClick: back,
              className: isEpisodeWorkspace ? "episode-topbar-back" : undefined,
            } : undefined}
            context={scrollChrome.state.context ? <div className={[
              "dashboard-topbar-context",
              `is-${scrollChrome.state.context.kind || "text"}`,
              scrollChrome.state.contextVisible ? "is-visible" : "",
            ].filter(Boolean).join(" ")} aria-hidden={!scrollChrome.state.contextVisible}>
              {scrollChrome.state.context.kind === "ask" ? <AppIcon name="ask-question" size={18} /> : null}
              {scrollChrome.state.context.imageUrl ? <img src={scrollChrome.state.context.imageUrl} alt="" /> : null}
              <span>{scrollChrome.state.context.label}</span>
            </div> : undefined}
          >
            {!signIn && <>
            <DashboardTopbarAction
              className={(scrollChrome.state.registered ? scrollChrome.state.goTopVisible : showPageGoTop) ? "dashboard-go-top is-visible" : "dashboard-go-top"}
              icon="arrow-up-to-line"
              iconSize={16}
              label={text("回到顶部", "Go top")}
              onClick={scrollChrome.state.registered ? scrollChrome.scrollToTop : () => window.scrollTo({ top: 0, behavior: "smooth" })}
              tabIndex={(scrollChrome.state.registered ? scrollChrome.state.goTopVisible : showPageGoTop) ? 0 : -1}
            />
            <DashboardTopbarAction className="topbar-hotkeys" icon="keyboard" iconSize={16} label={text("键盘快捷键", "Keyboard shortcuts")} onClick={openHotkeys} />
            <DashboardTopbarAction className="topbar-feedback" icon="feedback-share" iconSize={14} label={text("反馈", "Feedback")} onClick={handleFeedback} />
            <DashboardTopbarAction className="topbar-add-content" href="/dashboard/new" icon="plus" iconSize={16} label={text("添加内容", "Add content")} />
            </>}
          </DashboardTopbar>
          <div className={isEpisodeWorkspace ? "page-frame episode-page-frame" : "page-frame"}>{children}</div>
        </div>
      </main>
      {account && signOutOpen && <SignOutDialog onClose={() => setSignOutOpen(false)} onConfirm={account.signOut} />}
      <nav className="mobile-nav" aria-label={text("移动端导航", "Mobile navigation")}>
        {mobileNav.map((item) => (
          <Link key={item.href} href={item.href} style={item.href === "/dashboard/episodes" ? libraryNavStyle : undefined} className={(item.href === "/dashboard/episodes" ? libraryIndexRoute : item.href === "/dashboard/ask" ? isAskRoute : pathname === item.href) ? "active" : ""}>
            <AppIcon name={item.icon} size={24} /><span>{item.label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}

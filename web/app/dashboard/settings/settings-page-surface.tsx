"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AppIcon, type AppIconName } from "../../../components/AppIcon";
import { useLanguage, type ContentSize, type Theme } from "../../../components/LanguageProvider";
import { useContentLanguage, setContentLanguage } from "../../../features/discovery/content-language";
import { LibrarySelect } from "../../../components/LibrarySelect";
import { AUTO_TRANSLATION_KEY, parseTranslationDisplayLanguage, type TranslationDisplayLanguage } from "../../../lib/translation-display-preference";
import { browserSettingsLocation, useSettingsSection, type SettingsLocation, type SettingsSection } from "./use-settings-section";
import { SettingsControlRow } from "./settings-control-row";
import { SettingsInfoDialog } from "./settings-info-dialog";
import "../../../components/demo-plan-badge.css";

const themes: Array<[Theme, string, string]> = [
  ["light", "浅色", "Light"],
  ["dark", "深色", "Dark"],
  ["system", "跟随系统", "System"],
];

const sizes: Array<[ContentSize, string, string]> = [
  ["s", "小", "S"],
  ["m", "中", "M"],
  ["l", "大", "L"],
  ["xl", "特大", "XL"],
];

const sectionDescriptions = {
  general: ["显示、语言与通知。", "Display, language, and notifications."],
  account: ["演示资料、密码与账户操作。", "Demo profile, password, and account actions."],
  connections: ["Notion、Readwise、Obsidian 与 Logseq。", "Notion, Readwise, Obsidian, and Logseq."],
  developer: ["语言模型与语音转录服务。", "Language-model and speech-to-text providers."],
  members: ["所有注册账号、积分与访问权限。", "Registered accounts, credits, and access."],
} as const;
const settingsSections: Array<{ id: SettingsSection; zh: string; en: string; icon: AppIconName }> = [
  { id: "general", zh: "通用", en: "General", icon: "sliders" },
  { id: "account", zh: "账户", en: "Account", icon: "user" },
  { id: "connections", zh: "连接", en: "Connections", icon: "connections" },
  { id: "developer", zh: "开发者", en: "Developer", icon: "key" },
  { id: "members", zh: "用户管理", en: "User Management", icon: "users" },
];

/** The shared Settings page: index, four sections, mobile full-screen sections and motion. The Developer section body
 * is a slot because its provider transport differs (Web HTTP profiles, iOS Native Keychain profiles). Hosted members
 * have no Developer section: only admins configure providers (ADR 0001 §4). */
export function SettingsPageSurface({ developer, showDeveloper = true, members, account, hosted = false, location = browserSettingsLocation }: { developer: ReactNode; showDeveloper?: boolean; members?: ReactNode; account?: ReactNode; hosted?: boolean; location?: SettingsLocation }) {
  const { theme, setTheme, contentSize, setContentSize, text } = useLanguage();
  const contentLanguage = useContentLanguage();
  const { section: requestedSection, sectionExplicit, closing, selectSection, closeSection } = useSettingsSection(location);
  // Hosted admins also manage members; nobody else has that section.
  const sections = settingsSections.filter((item) => (item.id !== "developer" || showDeveloper) && (item.id !== "members" || Boolean(members)));
  const deniedMembers = hosted && requestedSection === "members" && !members;
  const section: SettingsSection = deniedMembers || sections.some((item) => item.id === requestedSection) ? requestedSection : "general";
  const [autoTranslation, setAutoTranslation] = useState<TranslationDisplayLanguage>("disabled");
  const [emailNotification, setEmailNotification] = useState(false);
  const [demoNickname, setDemoNickname] = useState("Local User");
  const [demoStatus, setDemoStatus] = useState("");
  const [infoDialog, setInfoDialog] = useState<{ title: string; description: string } | null>(null);
  const [previewExpanded, setPreviewExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => { if (cancelled) return; setAutoTranslation(parseTranslationDisplayLanguage(window.localStorage.getItem(AUTO_TRANSLATION_KEY))); setEmailNotification(window.localStorage.getItem("pnlab-demo-email-notification") === "true"); setDemoNickname(window.localStorage.getItem("pnlab-demo-nickname") || "Local User"); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) { setInfoDialog(null); setDemoStatus(""); } });
    return () => { cancelled = true; };
  }, [section, sectionExplicit]);

  function handleChoiceKey(event: React.KeyboardEvent<HTMLButtonElement>) {
    const buttons = [...event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('button')];
    const index = buttons.indexOf(event.currentTarget);
    const target = event.key === "ArrowRight" ? (index + 1) % buttons.length : event.key === "ArrowLeft" ? (index + buttons.length - 1) % buttons.length : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : null;
    if (target === null) return;
    event.preventDefault(); buttons[target].focus(); buttons[target].click();
  }

  const generalPanel = <>
    <header className="settings-section-heading settings-section-intro"><div><h1>{text("通用", "General")}</h1><p>{hosted ? text("调整阅读、语言与外观偏好。", "Adjust reading, language and appearance preferences.") : text("调整这个本地工作区的默认阅读和通知行为。", "Tune the default reading and notification behavior for this local workspace.")}</p></div></header>
    <section className="settings-reference-group">
      <h2>{text("显示", "Display")}</h2><p className="settings-group-description">{text("选择界面主题和节目内容字号。", "Choose the interface theme and episode content text size.")}</p>
      <SettingsControlRow label={text("主题", "Theme")}><div className="settings-theme-options" role="tablist" aria-label={text("主题", "Theme")}>{themes.map(([value, zh, en]) => <button type="button" role="tab" aria-selected={theme === value} key={value} className={theme === value ? "active" : ""} tabIndex={theme === value ? 0 : -1} onKeyDown={handleChoiceKey} onClick={() => setTheme(value)}><AppIcon name={value === "light" ? "sun" : value === "dark" ? "moon-star" : "sun-moon"} size={16} />{text(zh, en)}</button>)}</div></SettingsControlRow>
      <SettingsControlRow label={text("内容字号", "Content Font Size")}><div className="settings-size-options" role="tablist" aria-label={text("内容字号", "Content Font Size")}>{sizes.map(([value, zh, en]) => <button type="button" role="tab" aria-selected={contentSize === value} key={value} className={contentSize === value ? "active" : ""} tabIndex={contentSize === value ? 0 : -1} onKeyDown={handleChoiceKey} onClick={() => setContentSize(value)} aria-label={text(zh, en)}><span>{en}</span></button>)}</div></SettingsControlRow>
      <p className="settings-field-help">{text("仅影响节目内容的字号。", "Only affects the font size of episode content.")}</p>
      <div className="settings-preview-frame"><button type="button" className={`settings-font-preview${previewExpanded ? " expanded" : ""}`} aria-expanded={previewExpanded} onClick={() => setPreviewExpanded((value) => !value)}>
        <span className={`settings-preview-text size-${contentSize}`}>{text("收听一段对话，有时让我们看见熟悉生活里不曾留意的细节；读回这些文字，又能发现新的问题和联系。你可以暂停、回顾，也可以沿着时间线继续探索。清晰的段落和舒适的行距，让长篇内容更容易阅读。留心每个具体的瞬间，或许就会发现值得继续追问的线索。", "A conversation can reveal details we have overlooked in everyday life. Reading it again helps us discover new questions and connections. Pause to reflect, return to a useful idea, or keep exploring along the timeline. Clear paragraphs and comfortable spacing make longer passages easier to read. A small detail may turn into a question worth pursuing.")}</span>
        <AppIcon name="chevron-down" size={16} />
      </button></div>
    </section>
    <section className="settings-reference-group">
      <h2>{text("语言", "Language")}</h2><p className="settings-group-description">{text("设置内容语言偏好及自动译文显示。", "Set content language preferences and automatic translation display.")}</p>
      <div className="settings-reference-row settings-control-row"><div><strong>{text("首选内容语言", "Preferred Content Language")}</strong></div><LibrarySelect variant="settings" label={text("首选内容语言", "Preferred Content Language")} leadingIcon="languages" value={contentLanguage} options={[{value:"all",label:text("全部", "All")},{value:"en",label:text("英语", "English")},{value:"zh",label:text("中文", "Chinese")},{value:"ja",label:text("日语", "Japanese")},{value:"ko",label:text("韩语", "Korean")}]} onChange={setContentLanguage} className="settings-language-select" /></div><p className="settings-field-help settings-language-note">{text("此设置不会改变界面语言。", "This setting does not affect UI language.")}</p><p className="settings-field-help">{text("仅筛选热门页面中具有明确语言标注的内容。", "Filters Trending content with a declared source language.")}</p>
      <div className="settings-reference-row settings-control-row"><div><strong>{text("自动显示翻译", "Auto Translation Display")}</strong></div><LibrarySelect variant="settings" label={text("自动显示翻译", "Auto Translation Display")} leadingIcon="languages" value={autoTranslation} options={[{value:"disabled",label:text("关闭", "Disabled")},{value:"en",label:"English"},{value:"zh-Hans",label:"简体中文"},{value:"zh-Hant",label:"繁體中文"},{value:"ja",label:"日本語"},{value:"ko",label:"한국어"}]} onChange={(value) => { setAutoTranslation(value); window.localStorage.setItem(AUTO_TRANSLATION_KEY,value); }} className="settings-language-select" /></div><p className="settings-field-help">{text("仅显示已完成的译文，不会自动调用模型。单集内的手动选择优先。", "Only displays completed translations; never calls a model. Per-episode choices take priority.")}</p>
    </section>
    <section className="settings-reference-group settings-notifications"><h2>{text("通知", "Notification")}</h2><p className="settings-group-description">{hosted ? text("邮件通知暂未开放。", "Email notifications are not available yet.") : text("选择是否启用本地演示邮件通知偏好。", "Choose whether to enable the local demo email notification preference.")}</p><div className="settings-reference-row"><strong>{text("邮件通知", "Email Notification")}</strong><button type="button" role="switch" aria-checked={!hosted && emailNotification} disabled={hosted} aria-label={hosted ? text("邮件通知", "Email notifications") : text("邮件通知（演示）", "Email notifications (demo)")} className={!hosted && emailNotification ? "settings-switch active" : "settings-switch"} onClick={() => { const next = !emailNotification; setEmailNotification(next); window.localStorage.setItem("pnlab-demo-email-notification", String(next)); }}><span /></button></div><p className="settings-field-help">{hosted ? text("登录和安全验证邮件按你的操作发送。", "Sign-in and security emails are sent when you request them.") : text("DEMO：保存通知偏好，不会实际发送邮件。", "DEMO: saves the preference without sending email.")}</p></section>
    <section className="settings-reference-group settings-version"><h2>{text("版本", "Version")}</h2><div className="settings-reference-row"><span>{hosted ? text("聆听网页版", "Lintin Web") : text("聆听本地实验版", "Lintin local lab")}</span><code>0.1.0</code></div></section>
  </>;

  const accountPanel = <>
    <header className="settings-section-heading settings-section-intro"><div><h1>{text("账户", "Account")}</h1><p>{text("管理本机演示资料、凭据和账户生命周期。", "Manage the local demo profile, credentials, and account lifecycle.")}</p></div>{!hosted && <span className="demo-plan-badge">DEMO</span>}</header>
    <section className="settings-panel settings-account-profile">
      <div className="settings-panel-heading"><h2>{text("个人资料", "Profile")}</h2><p>{text("更新在聆听本地界面中显示的名称。", "Update the name shown across this local workspace.")}</p></div>
      <label className="settings-account-field"><span>{text("昵称", "Nickname")}</span><input aria-label={text("昵称", "Nickname")} value={demoNickname} onChange={(event) => setDemoNickname(event.target.value)} onBlur={() => { window.localStorage.setItem("pnlab-demo-nickname", demoNickname.trim() || "Local User"); setDemoNickname((value) => value.trim() || "Local User"); setDemoStatus(text("昵称只保存在这台电脑上。", "Nickname saved on this computer only.")); }} /><small>{text("仅用于本地显示，可以使用真实姓名或化名。", "A local display name. It can be your real name or a pseudonym.")}</small></label>
      <label className="settings-account-field"><span>{text("邮箱", "Email")}</span><div className="settings-email-field"><AppIcon name="email" size={14} /><input aria-label={text("邮箱", "Email")} value="demo@local" disabled /></div><small>{text("演示身份没有登录凭据，邮箱不可更改。", "The local-only demo identity has no sign-in credential and cannot be changed.")}</small></label>
    </section>
    <section className="settings-panel settings-account-action"><div className="settings-panel-heading"><h2>{text("密码", "Password")}</h2><p>{text("演示账户没有密码或邮件验证流程。", "The demo account has no password or email verification flow.")}</p></div><button type="button" className="settings-secondary-button" onClick={() => setDemoStatus(text("DEMO：未发送重置邮件。", "DEMO: no reset email was sent."))}>{text("重置密码", "Reset Password")}</button><small>{text("此按钮仅演示参考交互，不会发送邮件。", "This control demonstrates the reference interaction and sends no email.")}</small></section>
    <section className="settings-panel settings-danger-zone"><div className="settings-panel-heading"><h2>{text("危险区域", "Danger Zone")}</h2><p>{text("演示模式不会删除账户或任何本地播客数据。", "Demo mode never deletes an account or local podcast data.")}</p></div><p>{text("本地数据的真实删除必须从对应资料页面明确执行。", "Real local data removal must be explicitly performed from its corresponding library screen.")}</p><button type="button" className="settings-danger-button" onClick={() => setDemoStatus(text("DEMO：未删除账户或本地数据。", "DEMO: no account or local data was deleted."))}>{text("删除账户", "Delete Account")}</button></section>
    {demoStatus ? <div className="settings-demo-message" role="status">{demoStatus}</div> : null}
  </>;

  const connectionItems: Array<{ name: string; icon: AppIconName; status: string; description: string; action: string; passive?: boolean }> = [
    { name: "Notion", icon: "notebook", status: hosted ? text("未接入", "Not available") : text("未连接 · DEMO", "Not Connected · DEMO"), description: text("将单集和片段发送到配置好的 Notion 数据库。", "Send episodes and clips to configured Notion databases."), action: hosted ? text("暂未接入", "Unavailable") : text("连接", "Connect") },
    { name: "Readwise", icon: "highlighter", status: hosted ? text("未接入", "Not available") : text("未连接 · DEMO", "Not Connected · DEMO"), description: text("将高亮和单集笔记发送到 Readwise。", "Send highlights and episode notes into Readwise."), action: hosted ? text("暂未接入", "Unavailable") : text("连接", "Connect") },
    { name: "Obsidian", icon: "brain", status: text("无需连接", "No Connection Required"), description: text("从发送/导出菜单下载适用于 Obsidian 的 Markdown。", "Download Obsidian-flavored markdown from Send."), action: text("使用方法", "How to use"), passive: true },
    { name: "Logseq", icon: "rows", status: text("无需连接", "No Connection Required"), description: text("从发送/导出菜单下载适用于 Logseq 的 Markdown。", "Download Logseq-flavored markdown from Send."), action: text("使用方法", "How to use"), passive: true },
  ];

  return (
    <div className={`settings-page settings-reference-layout${sectionExplicit ? " settings-detail" : " settings-index"}${closing ? " settings-closing" : ""}`}>
      <section className="settings-mobile-index"><h1>{text("设置", "Settings")}</h1><p>{text("选择需要管理的设置分类。", "Choose a category to manage your workspace preferences.")}</p>{sections.map((item) => <a key={item.id} href={`?section=${item.id}`} onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); selectSection(item.id); }}><span className="settings-category-icon"><AppIcon name={item.icon} size={20} /></span><span><strong>{text(item.zh, item.en)}</strong><small>{hosted && item.id === "account" ? text("个人资料、密码与账号操作。", "Profile, password and account actions.") : text(sectionDescriptions[item.id][0], sectionDescriptions[item.id][1])}</small></span><AppIcon name="chevron-right" size={16} /></a>)}</section>
      <nav className="settings-section-nav" aria-label={text("设置分类", "Settings sections")}>
        {sections.map((item) => <a key={item.id} href={`?section=${item.id}`} className={section === item.id ? "active" : ""} onClick={(event) => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); selectSection(item.id); }} aria-current={section === item.id ? "page" : undefined}><AppIcon name={item.icon} size={18} /><span>{text(item.zh, item.en)}</span></a>)}
      </nav>
      <main className="settings-section-content">
      <header className="settings-mobile-header"><button type="button" aria-label={text("返回设置", "Back to settings")} onClick={closeSection}><AppIcon name="chevron-left" size={16} /></button><h1>{text(settingsSections.find(item => item.id === section)!.zh, settingsSections.find(item => item.id === section)!.en)}</h1></header>
      <div className="settings-section-scroll" key={section}>
      {section === "general" ? generalPanel : null}
      {section === "account" ? account ?? accountPanel : null}
      {section === "developer" ? <>
      <header className="settings-section-heading settings-section-intro"><div><h1>{text("开发者", "Developer")}</h1><p>{text("配置模型与转录服务。", "Manage model and transcription services.")}</p></div></header>
      {developer}
      </> : null}

      {section === "members" ? <>
      <header className="settings-section-heading settings-section-intro"><div><h1>{text("用户管理", "User Management")}</h1><p>{text("管理所有注册用户、积分与账号权限。", "Manage registered users, credits, and account access.")}</p></div></header>
      {members ?? <section className="settings-panel" role="status"><h2>{text("需要管理员权限", "Administrator access required")}</h2><p>{text("请使用已有管理员账号登录后管理用户。", "Sign in with an administrator account to manage users.")}</p></section>}
      </> : null}

      {section === "connections" ? <>
      <header className="settings-section-heading settings-section-intro"><div><h1>{text("连接", "Connections")}</h1><p>{hosted ? text("使用可用的导出与知识库工具。", "Use available export and knowledge-base tools.") : text("连接此本地工作区使用的导出和知识库工具。", "Connect export and knowledge-base tools used by this local workspace.")}</p></div>{!hosted && <span className="demo-plan-badge">DEMO</span>}</header>
      <section className="settings-panel settings-connections-panel">
        <div className="settings-panel-heading"><h2>{text("导出目标", "Export Destinations")}</h2><p>{text("管理外部目标和基于文件的导出格式。", "Manage external destinations and file-based export formats.")}</p></div>
        <div className="settings-connection-list">
          {connectionItems.map((item) => <article className="settings-connection-row" key={item.name}><div className="settings-connection-icon"><AppIcon name={item.icon} size={22} /></div><div className="settings-connection-copy"><div><h3>{item.name}</h3><span>{item.status}</span></div><p>{item.description}</p></div><button type="button" className={item.passive ? "settings-secondary-button" : "settings-primary-button"} aria-haspopup="dialog" disabled={hosted && !item.passive} onClick={() => setInfoDialog({ title: item.passive ? text(`使用 ${item.name}`, `Use with ${item.name}`) : `${item.name} · DEMO`, description: item.passive ? text(`无需连接账户。打开单集的导出菜单，选择 ${item.name}，下载 Markdown 文件后导入 ${item.name}。`, `No account connection is required. Open an episode's Export dialog, choose ${item.name}, download the Markdown file, then import it into ${item.name}.`) : text(`此处为连接界面的本地演示，未向 ${item.name} 发起第三方授权。`, `This is a local connection demo; no third-party authorization was started for ${item.name}.`) })}>{item.action}</button></article>)}
        </div>
      </section>
      {demoStatus ? <div className="settings-demo-message" role="status">{demoStatus}</div> : null}
      </> : null}
      </div>
      </main>
      {infoDialog ? <SettingsInfoDialog {...infoDialog} onClose={() => setInfoDialog(null)} /> : null}
    </div>
  );
}

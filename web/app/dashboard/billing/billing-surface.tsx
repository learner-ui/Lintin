"use client";

import { useCallback, useEffect, useState } from "react";
import { AppIcon, type AppIconName } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { ShellLink, type ShellAccount } from "../../../components/ShellPlatform";
import { SignOutDialog } from "../../../features/accounts/sign-out-dialog";
import styles from "./billing-account.module.css";
import "../../../components/demo-plan-badge.css";
import { creditsUpdate, fetchCredits, type CreditBalance, type CreditTransaction, type CreditsUpdate } from "../../../features/accounts/credits";

function formatIsoTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const h = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${y}-${m}-${day} ${h}:${min}`;
  } catch {
    return iso;
  }
}

function DemoActionButton({ icon, label, onClick }: { icon: AppIconName; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}>
      <AppIcon name={icon} size={16} />
      <span>{label}</span>
    </button>
  );
}

export function BillingSurface({ welcomeCredits = 100, account }: { welcomeCredits?: number; account?: ShellAccount } = {}) {
  const { text } = useLanguage();
  const [notice, setNotice] = useState("");
  const [credits, setCredits] = useState<CreditBalance | null>(null);
  const [transactions, setTransactions] = useState<CreditTransaction[]>([]);
  const [checkingIn, setCheckingIn] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);

  const showDemoNotice = (zh: string, en: string) => setNotice(text(zh, en));

  const applyCredits = useCallback((detail: CreditsUpdate | null) => {
    if (detail?.credits) setCredits(detail.credits);
    if (Array.isArray(detail?.recent_transactions)) setTransactions(detail.recent_transactions);
  }, []);
  const loadCredits = () => fetchCredits().then(applyCredits);

  useEffect(() => {
    const controller = new AbortController();
    fetchCredits(controller.signal).then((detail) => {
      if (!controller.signal.aborted) applyCredits(detail);
    });
    const handleCreditsUpdated = (event: Event) => applyCredits(creditsUpdate(event));
    window.addEventListener("pnlab:credits-updated", handleCreditsUpdated);
    return () => {
      controller.abort();
      window.removeEventListener("pnlab:credits-updated", handleCreditsUpdated);
    };
  }, [applyCredits]);

  const handleCheckin = async () => {
    if (checkingIn || credits?.checked_in_today) return;
    setCheckingIn(true);
    try {
      const res = await fetch("/api/user/credits/checkin", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        if (data.credits) setCredits(data.credits);
        if (Array.isArray(data.recent_transactions)) setTransactions(data.recent_transactions);
        setNotice(data.message || text("签到成功！", "Check-in successful!"));
        window.dispatchEvent(new CustomEvent("pnlab:credits-updated", { detail: data }));
      } else {
        const err = await res.json().catch(() => null);
        setNotice(err?.detail || text("签到失败，请稍后重试", "Check-in failed"));
      }
    } catch {
      setNotice(text("网络异常，请重试", "Network error, please retry"));
    } finally {
      setCheckingIn(false);
    }
  };

  const balance = credits?.balance ?? (account ? 0 : 100);
  const checkedInToday = Boolean(credits?.checked_in_today);
  // Estimate audio hours covered at 1.6 credits / minute
  const hoursCovered = (Math.max(1, balance) / 1.6 / 60).toFixed(1);

  // Check if today is weekend (Saturday or Sunday)
  const isWeekend = [0, 6].includes(new Date().getDay());
  const todayBonus = isWeekend ? "+2" : "+1";

  return (
    <div className="billing-demo-page">
      <section className={`billing-account-overview ${account ? styles.hostedOverview : ""}`} aria-labelledby="billing-account-name">
        <div className={`billing-account-identity ${account ? styles.accountIdentity : ""}`}>
          <div className={account ? styles.accountAvatar : "demo-account-avatar"}>
            {account ? <span>{account.email[0]?.toUpperCase()}</span> : <AppIcon name="user" size={23} />}
          </div>
          <div className={account ? styles.accountCopy : undefined}>
            <div className={account ? styles.accountTitle : "billing-account-title"}>
              {!account && <span className="demo-plan-badge">{balance} {text("积分", "Credits")}</span>}
              <h1 id="billing-account-name">{account?.email ?? "demo@local"}</h1>
            </div>
            <p>{account ? text("账号、快捷操作与帮助。", "Membership, account shortcuts, and support.") : text("个人积分账户、每日打卡与使用记录。", "Personal credits account, daily check-in, and usage history.")}</p>
          </div>
        </div>
        <div className="billing-account-actions">
          <ShellLink href="/dashboard/settings">
            <AppIcon name="settings" size={16} />
            {text("设置", "Settings")}
          </ShellLink>
          <DemoActionButton
            icon="calendar"
            label={text("每日签到", "Daily Check-in")}
            onClick={() => window.dispatchEvent(new CustomEvent("pnlab:open-checkin"))}
          />
          <DemoActionButton
            icon="help"
            label={text("帮助", "Help")}
            onClick={() => window.dispatchEvent(new CustomEvent("pnlab:open-help"))}
          />
          <DemoActionButton
            icon="logout"
            label={text("退出登录", "Sign Out")}
            onClick={() => account ? setSignOutOpen(true) : showDemoNotice("演示模式不会执行退出，也不会删除本地数据。", "Demo mode does not sign out or remove local data.")}
          />
        </div>
      </section>
      {account && signOutOpen && <SignOutDialog onClose={() => setSignOutOpen(false)} onConfirm={account.signOut} />}

      <div className="billing-sections">
        <section className="billing-status-section" aria-labelledby="billing-status-title">
          <div className="billing-section-heading">
            <h2 id="billing-status-title">{text("当前状态", "Current Status")}</h2>
            <p>{text("查看可用积分、今日打卡奖励与权益消费规则。", "Review your available credits, daily check-in rewards, and usage rules.")}</p>
          </div>
          <div className="billing-status-grid">
            {/* Card 1: Available Credits */}
            <article className="billing-status-card billing-current-plan">
              <header>
                <h3>{text("可用积分", "Available Credits")}</h3>
                <span className="billing-card-icon"><AppIcon name="credits" size={22} /></span>
              </header>
              <div className="billing-credit-count">
                <AppIcon name="credits" size={22} />
                <strong>{credits || !account ? balance : "—"}</strong>
                <span>{text("积分", "credits")}</span>
              </div>
              <div className="billing-status-body" style={{ flex: 1, padding: "0 16px 12px" }}>
                <p>
                  {text("约可转录提炼", "Covers approximately")}{" "}
                  <strong>{hoursCovered} {text("小时播客音频", "hours of audio")}</strong>
                  （{text("按 1.6 积分/分钟换算", "1.6 pts/min")}）。
                </p>
                <p className="billing-info-note">
                  <AppIcon name="info" size={16} />
                  <span>{welcomeCredits === 200 ? text("首次自行注册赠送 200 积分；受邀账户以管理员设置的额度为准。", "New self-registered accounts receive 200 credits; invited accounts keep their assigned credits.") : text("新注册账号赠送 100 初始积分，可直接用于单集语音识别与全套 AI 知识提炼。", "100 initial credits granted to new accounts for full ASR and AI knowledge processing.")}</span>
                </p>
              </div>
              <div className="billing-card-actions">
                <DemoActionButton
                  icon="refresh-ccw"
                  label={text("刷新余额", "Refresh Balance")}
                  onClick={loadCredits}
                />
              </div>
            </article>

            {/* Card 2: Daily Check-in */}
            <article className="billing-status-card billing-processing-card">
              <header>
                <h3>{text("每日签到打卡", "Daily Check-in")}</h3>
                <span className="billing-card-icon"><AppIcon name="sparkles" size={22} /></span>
              </header>
              <div className="billing-credit-count">
                <strong>{todayBonus}</strong>
                <span>{text("今日打卡奖励", "today's reward")}</span>
              </div>
              <div className="billing-status-body" style={{ flex: 1, padding: "0 16px 12px" }}>
                <p>{text("工作日签到领 1 积分，周末领 2 积分。签到积分 30 天滚动有效，可直接用于转录与阅读。", "Check in for 1 credit on weekdays and 2 credits on weekends. Valid for 30 days.")}</p>
                <p className="billing-info-note">
                  <AppIcon name="sparkles" size={16} />
                  <span>{checkedInToday ? text("今日打卡奖励已到账，明天再来领！", "Today's reward is in your account. Come back tomorrow!") : text("打卡积分直接抵扣转录和查阅，无需繁琐兑换。", "Check-in credits directly offset transcription and reading.")}</span>
                </p>
              </div>
              <div className="billing-card-actions">
                {checkedInToday ? (
                  <button type="button" disabled className="billing-checkin-btn checked" aria-disabled="true">
                    <AppIcon name="check" size={16} />
                    <span>{text("今日已打卡", "Checked In Today")}</span>
                  </button>
                ) : (
                  <button type="button" className="billing-checkin-btn active" onClick={handleCheckin} disabled={checkingIn}>
                    <AppIcon name="sparkles" size={16} />
                    <span>{checkingIn ? text("打卡中…", "Checking in…") : text("立即打卡领积分", "Check In Now")}</span>
                  </button>
                )}
              </div>
            </article>

            {/* Card 3: Rules & Fair Share */}
            <article className="billing-status-card billing-extra-card">
              <header>
                <h3>{text("积分与共享规则", "Rules & Fair Share")}</h3>
                <span className="billing-card-icon"><AppIcon name="circle-check" size={22} /></span>
              </header>
              <div className="billing-status-body">
                <ul className="billing-rules-list">
                  <li>
                    <span>⚡ {text("转录新单集", "Transcribe New")}</span>
                    <strong>1.6 {text("分/分钟", "pts/min")}</strong>
                  </li>
                  <li>
                    <span>📖 {text("查阅已转录", "Read Processed")}</span>
                    <strong>3 {text("分/期 (1分返首发)", "pts (1 pt rebate)")}</strong>
                  </li>
                  <li>
                    <span>💬 {text("单集 AI 对话", "Episode Chat")}</span>
                    <strong>1 {text("分/次", "pt/call")}</strong>
                  </li>
                  <li>
                    <span>🔎 {text("问播客", "Ask Podcasts")}</span>
                    <strong>2 {text("分/次", "pts/call")}</strong>
                  </li>
                  <li>
                    <span>🌐 {text("翻译与片段 AI", "Translation & Clip AI")}</span>
                    <strong>1 {text("分/次", "pt/call")}</strong>
                  </li>
                  <li>
                    <span>🛡️ {text("首发回本封顶", "Rebate Cap")}</span>
                    <strong>100% {text("当期投入", "of cost")}</strong>
                  </li>
                </ul>
                <p className="billing-rules-note">
                  {text("公平共享机制：公共已处理单集无需重复转录；越多人查阅你的首发单集，返还越多。", "Fair share: Public episodes are processed once; more readers yield first-publisher rebates.")}
                </p>
              </div>
              <div className="billing-card-actions">
                <button type="button" disabled aria-disabled="true">
                  <AppIcon name="info" size={16} />
                  <span>{text("公平共享机制", "Fair Share Mechanism")}</span>
                </button>
              </div>
            </article>
          </div>
        </section>

        {/* Lower Section: Credit Ledger & Transactions */}
        <section className="billing-plans-section" aria-labelledby="billing-plans-title">
          <div className="billing-plans-heading">
            <div>
              <h2 id="billing-plans-title">{text("积分流水明细", "Credit History & Ledger")}</h2>
              <p>{text("记录所有积分获取、每日打卡奖励、转录预扣与首发返还明细（不可变账本）。", "Immutable transaction ledger for all earned rewards, check-ins, deductions, and rebates.")}</p>
            </div>
            <span className="billing-demo-comparison">
              <AppIcon name="history" size={15} />
              {text("不可变账本", "Immutable Ledger")}
            </span>
          </div>

          <div className="billing-ledger-container">
            {transactions.length === 0 ? (
              <div className="billing-ledger-empty">
                <AppIcon name="history" size={24} />
                <p>{text("暂无流水记录", "No transactions yet")}</p>
              </div>
            ) : (
              <table className="billing-ledger-table">
                <thead>
                  <tr>
                    <th>{text("时间", "Date")}</th>
                    <th>{text("事项说明", "Description")}</th>
                    <th>{text("积分变动", "Change")}</th>
                    <th>{text("结余", "Balance")}</th>
                    <th>{text("有效期", "Validity")}</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.map((tx) => (
                    <tr key={tx.id}>
                      <td style={{ whiteSpace: "nowrap", color: "var(--text-secondary)" }}>
                        {formatIsoTime(tx.created_at)}
                      </td>
                      <td>
                        <strong>{tx.title}</strong>
                      </td>
                      <td>
                        <span className={tx.amount > 0 ? "credit-tx-plus" : "credit-tx-minus"}>
                          {tx.amount > 0 ? `+${tx.amount}` : tx.amount} {text("积分", "pts")}
                        </span>
                      </td>
                      <td style={{ fontFamily: "var(--font-mono, monospace)" }}>
                        {tx.balance_after} {text("积分", "pts")}
                      </td>
                      <td style={{ color: "var(--text-secondary)" }}>
                        {tx.expires_at ? text("30天有效", "30d validity") : text("永久有效", "Permanent")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="billing-legal-notes">
            <p>
              <sup>*</sup>
              {text(`首次自助注册可获 ${welcomeCredits} 积分，邀请账号以实际发放为准；积分用于转录和 AI 功能。`, `First self-registration receives ${welcomeCredits} credits; invited accounts use their granted balance.`)}
            </p>
            <p>
              <sup>*</sup>
              {text("充值通道将在后续成本进一步降低后开放，届时将提供更高的兑换比例（更少费用转录更长时间）。", "Top-up options will open after further cost reduction, providing higher credit ratios for longer audio.")}
            </p>
            <p>
              <sup>*</sup>
              {account ? text("当前未开放在线充值。账号、积分和个人记录均由服务器管理。", "Online top-ups are not available. Your account, credits and personal records are managed by the server.") : text("演示模式下不会连接第三方支付，所有本地数据和配置均完整保留。", "Demo mode does not connect third-party payments; all local data remains intact.")}
            </p>
          </div>
        </section>
      </div>

      {notice ? (
        <div className="billing-demo-notice" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice("")} aria-label={text("关闭提示", "Dismiss notice")}>
            <AppIcon name="x" size={15} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

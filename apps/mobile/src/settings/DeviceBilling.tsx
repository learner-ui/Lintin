import '../../../../web/app/billing.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppIcon } from '../../../../web/components/AppIcon';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { LibraryConfirmationDialog } from '../../../../web/components/LibraryConfirmationDialog';
import { ShellLink } from '../../../../web/components/ShellPlatform';
import {
  creditsUpdate,
  type CreditBalance,
  type CreditTransaction,
  type CreditsUpdate,
} from '../../../../web/features/accounts/credits';
import { clearCloudEpisodeDetailCache } from '../cloud/cloud-episode-detail';
import { useCloudMode } from '../cloud/CloudModeProvider';
import { cloudApi, cloudPlugin, requireCloudDevice, signedOutMode } from '../cloud/cloud-client';
import styles from './billing-account.module.css';

const WELCOME_CREDITS = 200;

type CachedBillingSnapshot = {
  scope: string;
  credits: CreditBalance | null;
  transactions: CreditTransaction[];
};

let cachedBillingSnapshot: CachedBillingSnapshot | null = null;

function readBillingSnapshot(scope: string | null): CachedBillingSnapshot | null {
  if (!scope || !cachedBillingSnapshot || cachedBillingSnapshot.scope !== scope) return null;
  return cachedBillingSnapshot;
}

function writeBillingSnapshot(scope: string | null, patch: Partial<Omit<CachedBillingSnapshot, 'scope'>>): void {
  if (!scope) return;
  const previous = readBillingSnapshot(scope);
  cachedBillingSnapshot = {
    scope,
    credits: patch.credits !== undefined ? patch.credits : (previous?.credits ?? null),
    transactions: patch.transactions !== undefined ? patch.transactions : (previous?.transactions ?? []),
  };
}

export function clearCachedBillingSnapshot(): void {
  cachedBillingSnapshot = null;
}

function formatIsoTime(iso: string): string {
  try {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    const h = String(parsed.getHours()).padStart(2, '0');
    const min = String(parsed.getMinutes()).padStart(2, '0');
    return `${y}-${m}-${day} ${h}:${min}`;
  } catch {
    return iso;
  }
}

export function DeviceBilling() {
  const { text } = useLanguage();
  const { state, select } = useCloudMode();
  const initialBilling = readBillingSnapshot(state.scope);
  const [notice, setNotice] = useState('');
  const [credits, setCredits] = useState<CreditBalance | null>(() => initialBilling?.credits ?? null);
  const [transactions, setTransactions] = useState<CreditTransaction[]>(() => initialBilling?.transactions ?? []);
  const [loadingCredits, setLoadingCredits] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const checkinCardRef = useRef<HTMLElement>(null);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshAbortRef.current?.abort();
    };
  }, []);

  const applyCredits = useCallback((detail: CreditsUpdate | null) => {
    if (!mountedRef.current || !detail) return;
    if (detail.credits) {
      setCredits(detail.credits);
      writeBillingSnapshot(state.scope, { credits: detail.credits });
    }
    if (Array.isArray(detail.recent_transactions)) {
      setTransactions(detail.recent_transactions);
      writeBillingSnapshot(state.scope, { transactions: detail.recent_transactions });
    }
  }, [state.scope]);

  const fetchHostedCredits = useCallback(async (signal?: AbortSignal) => {
    const data = await cloudApi<CreditsUpdate>('/api/user/credits', { signal });
    if (signal?.aborted || !mountedRef.current) return;
    applyCredits(data);
    return data;
  }, [applyCredits]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchHostedCredits(controller.signal).catch(() => {
      // Initial shell fetch handles transient network errors silently.
    });
    const handleCreditsUpdated = (event: Event) => {
      applyCredits(creditsUpdate(event));
    };
    window.addEventListener('pnlab:credits-updated', handleCreditsUpdated);
    return () => {
      controller.abort();
      window.removeEventListener('pnlab:credits-updated', handleCreditsUpdated);
    };
  }, [applyCredits, fetchHostedCredits]);

  const handleRefreshCredits = async () => {
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    setLoadingCredits(true);
    try {
      const data = await fetchHostedCredits(controller.signal);
      if (!controller.signal.aborted && data) {
        window.dispatchEvent(new CustomEvent('pnlab:credits-updated', { detail: data }));
      }
    } catch (error) {
      if (!controller.signal.aborted && mountedRef.current) {
        setNotice(error instanceof Error ? error.message : text('刷新积分失败，请稍后重试', 'Failed to refresh credits'));
      }
    } finally {
      if (mountedRef.current && refreshAbortRef.current === controller) {
        setLoadingCredits(false);
      }
    }
  };

  const handleCheckin = async () => {
    if (checkingIn || credits?.checked_in_today) return;
    const previousCredits = credits;
    const bonusAmount = [0, 6].includes(new Date().getDay()) ? 2 : 1;
    setCheckingIn(true);
    if (previousCredits) {
      setCredits({
        ...previousCredits,
        balance: Number((previousCredits.balance + bonusAmount).toFixed(2)),
        total_earned: Number((previousCredits.total_earned + bonusAmount).toFixed(2)),
        checked_in_today: true,
      });
    }
    try {
      const data = await cloudApi<CreditsUpdate & { message?: string }>('/api/user/credits/checkin', {
        method: 'POST',
      });
      if (!mountedRef.current) return;
      applyCredits(data);
      setNotice(data.message || text('签到成功！', 'Check-in successful!'));
      window.dispatchEvent(new CustomEvent('pnlab:credits-updated', { detail: data }));
    } catch (error) {
      if (mountedRef.current) {
        if (previousCredits) {
          setCredits(previousCredits);
          writeBillingSnapshot(state.scope, { credits: previousCredits });
        }
        setNotice(error instanceof Error ? error.message : text('签到失败，请稍后重试', 'Check-in failed'));
      }
    } finally {
      if (mountedRef.current) setCheckingIn(false);
    }
  };

  const handleCheckinShortcut = () => {
    checkinCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (checkedInToday) {
      setNotice(text('今日打卡奖励已到账，明天再来领！', "Today's reward is in your account. Come back tomorrow!"));
      return;
    }
    void handleCheckin();
  };

  const confirmSignOut = async () => {
    requireCloudDevice();
    clearCachedBillingSnapshot();
    clearCloudEpisodeDetailCache();
    await cloudPlugin.logout();
    select(signedOutMode);
  };

  const accountEmail = state.user?.email ?? '';
  const avatarLabel = (state.user?.display_name || accountEmail || '?')[0]?.toUpperCase() ?? '?';
  const balance = credits?.balance ?? 0;
  const checkedInToday = Boolean(credits?.checked_in_today);
  const hoursCovered = (Math.max(1, balance) / 1.6 / 60).toFixed(1);
  const isWeekend = [0, 6].includes(new Date().getDay());
  const todayBonus = isWeekend ? '+2' : '+1';

  return (
    <div className="billing-demo-page">
      <section className={`billing-account-overview ${styles.hostedOverview}`} aria-labelledby="billing-account-name">
        <div className={`billing-account-identity ${styles.accountIdentity}`}>
          <div className={styles.accountAvatar}>
            <span>{avatarLabel}</span>
          </div>
          <div className={styles.accountCopy}>
            <div className={styles.accountTitle}>
              <h1 id="billing-account-name">{accountEmail}</h1>
            </div>
            <p>{text('账号、快捷操作与帮助。', 'Membership, account shortcuts, and support.')}</p>
          </div>
        </div>
        <div className="billing-account-actions">
          <ShellLink href="/dashboard/settings">
            <AppIcon name="settings" size={16} />
            {text('设置', 'Settings')}
          </ShellLink>
          <button type="button" onClick={handleCheckinShortcut}>
            <AppIcon name="calendar" size={16} />
            <span>{text('每日签到', 'Daily Check-in')}</span>
          </button>
          <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('pnlab:open-help'))}>
            <AppIcon name="help" size={16} />
            <span>{text('帮助', 'Help')}</span>
          </button>
          <button type="button" onClick={() => setSignOutOpen(true)}>
            <AppIcon name="logout" size={16} />
            <span>{text('退出登录', 'Sign Out')}</span>
          </button>
        </div>
      </section>

      {signOutOpen ? (
        <LibraryConfirmationDialog
          appearance="default"
          destructive
          title={text('退出登录', 'Sign Out')}
          description={text('确定要退出登录吗？', 'Are you sure you want to sign out?')}
          confirmLabel={text('退出登录', 'Sign Out')}
          pendingLabel={text('正在退出…', 'Signing out…')}
          onClose={() => setSignOutOpen(false)}
          onConfirm={confirmSignOut}
        />
      ) : null}

      <div className="billing-sections">
        <section className="billing-status-section" aria-labelledby="billing-status-title">
          <div className="billing-section-heading">
            <h2 id="billing-status-title">{text('当前状态', 'Current Status')}</h2>
            <p>{text('查看可用积分、今日打卡奖励与权益消费规则。', 'Review your available credits, daily check-in rewards, and usage rules.')}</p>
          </div>

          <div className="billing-status-grid">
            <article className="billing-status-card billing-current-plan">
              <header>
                <h3>{text('可用积分', 'Available Credits')}</h3>
                <span className="billing-card-icon"><AppIcon name="credits" size={22} /></span>
              </header>
              <div className="billing-credit-count">
                <AppIcon name="credits" size={22} />
                <strong>{credits ? balance : '—'}</strong>
                <span>{text('积分', 'credits')}</span>
              </div>
              <div className="billing-status-body" style={{ flex: 1, padding: '0 16px 12px' }}>
                <p>
                  {text('约可转录提炼', 'Covers approximately')}{' '}
                  <strong>{hoursCovered} {text('小时播客音频', 'hours of audio')}</strong>
                  （{text('按 1.6 积分/分钟换算', '1.6 pts/min')}）。
                </p>
                <p className="billing-info-note">
                  <AppIcon name="info" size={16} />
                  <span>{text('首次自行注册赠送 200 积分；受邀账户以管理员设置的额度为准。', 'New self-registered accounts receive 200 credits; invited accounts keep their assigned credits.')}</span>
                </p>
              </div>
              <div className="billing-card-actions">
                <button type="button" onClick={() => void handleRefreshCredits()} disabled={loadingCredits}>
                  <AppIcon name="refresh-ccw" size={16} />
                  <span>{loadingCredits ? text('刷新中…', 'Refreshing…') : text('刷新余额', 'Refresh Balance')}</span>
                </button>
              </div>
            </article>

            <article ref={checkinCardRef} className="billing-status-card billing-processing-card">
              <header>
                <h3>{text('每日签到打卡', 'Daily Check-in')}</h3>
                <span className="billing-card-icon"><AppIcon name="sparkles" size={22} /></span>
              </header>
              <div className="billing-credit-count">
                <strong>{todayBonus}</strong>
                <span>{text('今日打卡奖励', "today's reward")}</span>
              </div>
              <div className="billing-status-body" style={{ flex: 1, padding: '0 16px 12px' }}>
                <p>{text('工作日签到领 1 积分，周末领 2 积分。签到积分 30 天滚动有效，可直接用于转录与阅读。', 'Check in for 1 credit on weekdays and 2 credits on weekends. Valid for 30 days.')}</p>
                <p className="billing-info-note">
                  <AppIcon name="sparkles" size={16} />
                  <span>
                    {checkedInToday
                      ? text('今日打卡奖励已到账，明天再来领！', "Today's reward is in your account. Come back tomorrow!")
                      : text('打卡积分直接抵扣转录和查阅，无需繁琐兑换。', 'Check-in credits directly offset transcription and reading.')}
                  </span>
                </p>
              </div>
              <div className="billing-card-actions">
                {checkedInToday ? (
                  <button type="button" disabled className="billing-checkin-btn checked" aria-disabled="true">
                    <AppIcon name="check" size={16} />
                    <span>{text('今日已打卡', 'Checked In Today')}</span>
                  </button>
                ) : (
                  <button type="button" className="billing-checkin-btn active" onClick={() => void handleCheckin()} disabled={checkingIn}>
                    <AppIcon name="sparkles" size={16} />
                    <span>{checkingIn ? text('打卡中…', 'Checking in…') : text('立即打卡领积分', 'Check In Now')}</span>
                  </button>
                )}
              </div>
            </article>

            <article className="billing-status-card billing-extra-card">
              <header>
                <h3>{text('积分与共享规则', 'Rules & Fair Share')}</h3>
                <span className="billing-card-icon"><AppIcon name="circle-check" size={22} /></span>
              </header>
              <div className="billing-status-body">
                <ul className="billing-rules-list">
                  <li>
                    <span>⚡ {text('转录新单集', 'Transcribe New')}</span>
                    <strong>1.6 {text('分/分钟', 'pts/min')}</strong>
                  </li>
                  <li>
                    <span>📖 {text('查阅已转录', 'Read Processed')}</span>
                    <strong>3 {text('分/期 (1分返首发)', 'pts (1 pt rebate)')}</strong>
                  </li>
                  <li>
                    <span>💬 {text('单集 AI 对话', 'Episode Chat')}</span>
                    <strong>1 {text('分/次', 'pt/call')}</strong>
                  </li>
                  <li>
                    <span>🔎 {text('问播客', 'Ask Podcasts')}</span>
                    <strong>2 {text('分/次', 'pts/call')}</strong>
                  </li>
                  <li>
                    <span>🌐 {text('翻译与片段 AI', 'Translation & Clip AI')}</span>
                    <strong>1 {text('分/次', 'pt/call')}</strong>
                  </li>
                  <li>
                    <span>🛡️ {text('首发回本封顶', 'Rebate Cap')}</span>
                    <strong>100% {text('当期投入', 'of cost')}</strong>
                  </li>
                </ul>
                <p className="billing-rules-note">
                  {text('公平共享机制：公共已处理单集无需重复转录；越多人查阅你的首发单集，返还越多。', 'Fair share: Public episodes are processed once; more readers yield first-publisher rebates.')}
                </p>
              </div>
              <div className="billing-card-actions">
                <button type="button" disabled aria-disabled="true">
                  <AppIcon name="info" size={16} />
                  <span>{text('公平共享机制', 'Fair Share Mechanism')}</span>
                </button>
              </div>
            </article>
          </div>
        </section>

        <section className="billing-plans-section" aria-labelledby="billing-plans-title">
          <div className="billing-plans-heading">
            <div>
              <h2 id="billing-plans-title">{text('积分流水明细', 'Credit History & Ledger')}</h2>
              <p>{text('记录所有积分获取、每日打卡奖励、转录预扣与首发返还明细（不可变账本）。', 'Immutable transaction ledger for all earned rewards, check-ins, deductions, and rebates.')}</p>
            </div>
            <span className="billing-demo-comparison">
              <AppIcon name="history" size={15} />
              {text('不可变账本', 'Immutable Ledger')}
            </span>
          </div>

          <div className="billing-ledger-container">
            {transactions.length === 0 ? (
              <div className="billing-ledger-empty">
                <AppIcon name="history" size={24} />
                <p>{text('暂无流水记录', 'No transactions yet')}</p>
              </div>
            ) : (
              <table className="billing-ledger-table">
                <thead>
                  <tr>
                    <th>{text('时间', 'Date')}</th>
                    <th>{text('事项说明', 'Description')}</th>
                    <th>{text('积分变动', 'Change')}</th>
                    <th>{text('结余', 'Balance')}</th>
                    <th>{text('有效期', 'Validity')}</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.map(tx => (
                    <tr key={tx.id}>
                      <td style={{ whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                        {formatIsoTime(tx.created_at)}
                      </td>
                      <td>
                        <strong>{tx.title}</strong>
                      </td>
                      <td>
                        <span className={tx.amount > 0 ? 'credit-tx-plus' : 'credit-tx-minus'}>
                          {tx.amount > 0 ? `+${tx.amount}` : tx.amount} {text('积分', 'pts')}
                        </span>
                      </td>
                      <td style={{ fontFamily: 'var(--font-mono, monospace)' }}>
                        {tx.balance_after} {text('积分', 'pts')}
                      </td>
                      <td style={{ color: 'var(--text-secondary)' }}>
                        {tx.expires_at ? text('30天有效', '30d validity') : text('永久有效', 'Permanent')}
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
              {text(
                `首次自助注册可获 ${WELCOME_CREDITS} 积分，邀请账号以实际发放为准；积分用于转录和 AI 功能。`,
                `First self-registration receives ${WELCOME_CREDITS} credits; invited accounts use their granted balance.`,
              )}
            </p>
            <p>
              <sup>*</sup>
              {text(
                '充值通道将在后续成本进一步降低后开放，届时将提供更高的兑换比例（更少费用转录更长时间）。',
                'Top-up options will open after further cost reduction, providing higher credit ratios for longer audio.',
              )}
            </p>
            <p>
              <sup>*</sup>
              {text(
                '当前未开放在线充值。账号、积分和个人记录均由服务器管理。',
                'Online top-ups are not available. Your account, credits and personal records are managed by the server.',
              )}
            </p>
          </div>
        </section>
      </div>

      {notice ? (
        <div className="billing-demo-notice" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label={text('关闭提示', 'Dismiss notice')}>
            <AppIcon name="x" size={15} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppIcon } from '../../../../web/components/AppIcon';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { activeCloudScope, cloudApi } from '../cloud/cloud-client';
import { registerCloudScopeClearHandler } from '../cloud/cloud-persistent-cache';
import styles from './asr-pool-monitor.module.css';

type PoolAccount = {
  id: string | number;
  label: string;
  provider: string;
  status: 'ready' | 'disabled' | 'cooldown' | 'exhausted' | 'auth_error';
  remaining_credits_usd: number;
  quota_unit: string;
  remaining_duration_display: string;
  in_flight_count: number;
  completed_jobs_count: number;
  failed_jobs_count: number;
  cooldown_until?: string | null;
};

type PoolJob = {
  transcript_id: string;
  account_label: string;
  status: 'queued' | 'submitted' | 'processing' | 'completed' | 'error' | 'failed';
  audio_duration_seconds?: number | null;
  billed_credits_usd: number;
  quota_unit: string;
  updated_at?: string | null;
};

type PoolSnapshot = {
  configured: boolean;
  checked_at: string;
  health?: {
    status: string;
    ready_accounts: number;
    total_accounts: number;
    total_remaining_credits_usd: number;
    total_remaining_duration_u35_pro_display: string;
  } | null;
  accounts: PoolAccount[];
  jobs: PoolJob[];
};

function validateSnapshot(value: unknown): PoolSnapshot {
  const result = value as PoolSnapshot | null;
  if (
    !result ||
    typeof result.configured !== 'boolean' ||
    typeof result.checked_at !== 'string' ||
    !Array.isArray(result.accounts) ||
    !Array.isArray(result.jobs) ||
    (result.configured && (!result.health || result.health.status !== 'ok'))
  ) {
    throw new Error('ASR 服务看板数据格式异常，请稍后刷新。');
  }
  return result;
}

type Text = (zh: string, en: string) => string;

function statusLabel(status: PoolAccount['status'] | PoolJob['status'], text: Text) {
  const labels = {
    ready: ['可用', 'Ready'],
    disabled: ['已停用', 'Disabled'],
    cooldown: ['冷却中', 'Cooling down'],
    exhausted: ['额度用尽', 'Exhausted'],
    auth_error: ['凭据异常', 'Credential error'],
    queued: ['排队中', 'Queued'],
    submitted: ['已提交', 'Submitted'],
    processing: ['处理中', 'Processing'],
    completed: ['已完成', 'Completed'],
    error: ['失败', 'Failed'],
    failed: ['失败', 'Failed'],
  } as const;
  const entry = labels[status] ?? ['未知', String(status)];
  return text(entry[0], entry[1]);
}

function amount(value: number, unit: string, locale: string) {
  return unit === 'usd'
    ? new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(value)
    : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
}

function formatTime(value: string | null | undefined, locale: string) {
  if (!value) return '—';
  return new Date(value).toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

let cachedPoolSnapshot: { scope: string; snapshot: PoolSnapshot } | null = null;

registerCloudScopeClearHandler(() => {
  cachedPoolSnapshot = null;
});

export function DeviceASRPoolMonitor() {
  const { text, locale } = useLanguage();
  const currentScope = activeCloudScope() ?? 'local';
  const initialPool = cachedPoolSnapshot && cachedPoolSnapshot.scope === currentScope ? cachedPoolSnapshot.snapshot : null;
  const [snapshot, setSnapshot] = useState<PoolSnapshot | null>(() => initialPool);
  const [loading, setLoading] = useState(() => initialPool === null);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);

  const refresh = useCallback(async (background = false) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    if (!background) setLoading(true);
    setError('');
    try {
      const scope = activeCloudScope() ?? 'local';
      const next = validateSnapshot(await cloudApi('/api/admin/asr-pool', { signal: controller.signal }));
      if (!controller.signal.aborted) {
        cachedPoolSnapshot = { scope, snapshot: next };
        setSnapshot(next);
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : text('ASR 服务暂时不可用。', 'ASR service is unavailable.'));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [text]);

  useEffect(() => {
    let cancelled = false;
    const hasInitial = Boolean(cachedPoolSnapshot && cachedPoolSnapshot.scope === (activeCloudScope() ?? 'local'));
    const frame = requestAnimationFrame(() => {
      if (!cancelled) void refresh(hasInitial);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      pending.current?.abort();
      pending.current = null;
    };
  }, [refresh]);

  const health = snapshot?.health;

  return (
    <div className={styles.monitor} aria-busy={loading}>
      <section className="settings-panel">
        <div className={styles.poolHeading}>
          <h2>{text('ASR 服务看板', 'ASR service monitor')}</h2>
          <button type="button" className="settings-secondary-button" disabled={loading} onClick={() => void refresh()}>
            <AppIcon name="refresh-ccw" size={16} />
            {loading ? text('读取中…', 'Loading…') : text('刷新', 'Refresh')}
          </button>
        </div>
        {error ? (
          <p className={styles.monitorError} role="alert">
            {error}
            {snapshot ? text(' 当前显示上次读取的数据。', ' Showing the previous snapshot.') : ''}
          </p>
        ) : null}
        {loading && !snapshot ? (
          <p role="status" className={styles.poolMuted}>{text('正在读取服务状态与账号池…', 'Loading service and account status…')}</p>
        ) : null}
        {snapshot && !snapshot.configured ? (
          <p role="status">{text('此服务器尚未配置 ASR 服务看板。', 'The ASR service monitor has not been configured on this server.')}</p>
        ) : null}
        {snapshot?.configured && health ? (
          <>
            <dl className={styles.metrics}>
              <div><dt>{text('服务状态', 'Service')}</dt><dd>{error ? text('暂时不可用', 'Unavailable') : text('在线', 'Online')}</dd></div>
              <div><dt>{text('可用账号', 'Ready accounts')}</dt><dd>{health.ready_accounts} / {health.total_accounts}</dd></div>
              <div><dt>{text('AssemblyAI 剩余额度', 'AssemblyAI remaining')}</dt><dd>{amount(health.total_remaining_credits_usd, 'usd', locale)}</dd></div>
              <div><dt>{text('预计可转录 · U3.5 Pro', 'Estimated time · U3.5 Pro')}</dt><dd>{health.total_remaining_duration_u35_pro_display}</dd></div>
            </dl>
            <p className={styles.poolMuted}>
              {text('额度与时长按账号池用量记录估算，以供应商实际余额为准。', 'Quota and time are estimates from the pool ledger; the provider balance is authoritative.')}
            </p>
            <p className={styles.updated}>{text('更新于 ', 'Updated ')}{formatTime(snapshot.checked_at, locale)}</p>
          </>
        ) : null}
      </section>
      {snapshot?.configured ? (
        <>
          <section className="settings-panel" aria-labelledby="asr-pool-accounts">
            <h2 id="asr-pool-accounts" className={styles.monitorTitle}>{text('账号池', 'Account pool')}</h2>
            {snapshot.accounts?.length ? (
              <ul className={styles.accounts}>
                {snapshot.accounts.map(account => (
                  <li key={account.id}>
                    <div className={styles.accountHeading}>
                      <div>
                        <strong>{account.label}</strong>
                        <small>{account.provider === 'assemblyai' ? 'AssemblyAI' : 'ElevenLabs'}</small>
                      </div>
                      <span>{statusLabel(account.status, text)}</span>
                    </div>
                    <dl className={styles.accountMetrics}>
                      <div>
                        <dt>{text('剩余额度', 'Remaining quota')}</dt>
                        <dd>
                          {amount(account.remaining_credits_usd, account.quota_unit, locale)}
                          {account.quota_unit === 'credits' ? text(' 积分', ' credits') : ''}
                        </dd>
                      </div>
                      <div><dt>{text('预计可转录', 'Estimated time')}</dt><dd>{account.remaining_duration_display}</dd></div>
                      <div><dt>{text('处理中 / 已完成 / 失败', 'Active / completed / failed')}</dt><dd>{account.in_flight_count} / {account.completed_jobs_count} / {account.failed_jobs_count}</dd></div>
                    </dl>
                    {account.cooldown_until ? (
                      <small className={styles.poolMuted}>{text('冷却至 ', 'Cooling until ')}{formatTime(account.cooldown_until, locale)}</small>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.poolMuted}>{text('账号池暂无账号。', 'No accounts in the pool.')}</p>
            )}
          </section>
          <section className="settings-panel" aria-labelledby="asr-pool-jobs">
            <h2 id="asr-pool-jobs" className={styles.monitorTitle}>{text('最近任务', 'Recent jobs')}</h2>
            {snapshot.jobs?.length ? (
              <ul className={styles.accounts} aria-label={text('最近 20 条转录任务', 'Latest 20 transcription jobs')}>
                {snapshot.jobs.map(job => (
                  <li key={job.transcript_id}>
                    <div className={styles.accountHeading}>
                      <div>
                        <strong title={job.transcript_id}>{job.transcript_id.slice(0, 12)}</strong>
                        <small>{job.account_label}</small>
                      </div>
                      <span>{statusLabel(job.status, text)}</span>
                    </div>
                    <dl className={styles.accountMetrics}>
                      <div>
                        <dt>{text('时长', 'Duration')}</dt>
                        <dd>{job.audio_duration_seconds == null ? '—' : `${Math.ceil(job.audio_duration_seconds / 60)} ${text('分钟', 'min')}`}</dd>
                      </div>
                      <div>
                        <dt>{text('用量', 'Usage')}</dt>
                        <dd>
                          {amount(job.billed_credits_usd, job.quota_unit, locale)}
                          {job.quota_unit === 'credits' ? text(' 积分', ' credits') : ''}
                        </dd>
                      </div>
                      <div><dt>{text('更新时间', 'Updated')}</dt><dd>{formatTime(job.updated_at, locale)}</dd></div>
                    </dl>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.poolMuted}>{text('暂无转录任务。', 'No transcription jobs yet.')}</p>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}

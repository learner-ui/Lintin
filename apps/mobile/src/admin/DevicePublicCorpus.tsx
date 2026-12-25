import { useCallback, useEffect, useState, type FormEvent } from 'react';
import '../../../../web/app/public-corpus.css';
import { AppIcon } from '../../../../web/components/AppIcon';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { ShellLink } from '../../../../web/components/ShellPlatform';
import { cloudApi } from '../cloud/cloud-client';
import { useCloudMode } from '../cloud/CloudModeProvider';

type PublicFeedSource = {
  id: number;
  source_url: string;
  resolved_feed_url: string | null;
  podcast_id: number | null;
  enabled: boolean;
  status: 'IDLE' | 'RUNNING' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED' | 'STALE';
  etag: string | null;
  last_modified: string | null;
  last_http_status: number | null;
  not_modified_count: number;
  last_checked_at: string | null;
  last_success_at: string | null;
  next_check_at: string | null;
  consecutive_failures: number;
  error_message: string | null;
};

type SyncOutcome = {
  result: 'UPDATED' | 'NOT_MODIFIED' | 'NOT_DUE' | 'FAILED';
  source: PublicFeedSource;
  error: string | null;
};

function hostLabel(value: string) {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}

export function DevicePublicCorpus() {
  const { locale, text } = useLanguage();
  const { state } = useCloudMode();
  const isAdmin = state.authenticated && state.user.role === 'admin';
  const [sources, setSources] = useState<PublicFeedSource[]>([]);
  const [sourceUrl, setSourceUrl] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(isAdmin);
  const [message, setMessage] = useState('');

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setSources(await cloudApi<PublicFeedSource[]>('/api/public-corpus/feeds', { signal }));
    } catch (error) {
      if (!signal?.aborted) {
        setMessage(error instanceof Error ? error.message : text('读取失败', 'Could not load feeds'));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [text]);

  useEffect(() => {
    if (!isAdmin) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [isAdmin, load]);

  if (!isAdmin) {
    return (
      <main className="public-corpus-page" role="alert">
        <header className="public-corpus-heading">
          <div>
            <span className="eyebrow">PUBLIC RSS</span>
            <h1>{text('公共语料来源', 'Public feed sources')}</h1>
          </div>
        </header>
        <section className="public-corpus-list">
          <p className="public-corpus-empty">{text('需要管理员权限才能管理公共语料来源。', 'Administrator access is required to manage public feeds.')}</p>
        </section>
        <p className="public-corpus-message">
          <ShellLink href="/dashboard/settings">{text('返回设置', 'Back to Settings')}</ShellLink>
        </p>
      </main>
    );
  }

  function dateTime(value: string | null) {
    if (!value) return text('尚未', 'Never');
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value));
  }

  function replaceSource(next: PublicFeedSource) {
    setSources(current => current.map(item => (item.id === next.id ? next : item)));
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = sourceUrl.trim();
    if (!value || busy) return;
    setBusy('register');
    setMessage('');
    try {
      const source = await cloudApi<PublicFeedSource>('/api/public-corpus/feeds', {
        method: 'POST',
        body: { source_url: value },
      });
      setSources(current => (current.some(item => item.id === source.id) ? current : [...current, source]));
      setSourceUrl('');
      setMessage(text('已登记，尚未联网。', 'Registered without fetching.'));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : text('登记失败', 'Registration failed'));
    } finally {
      setBusy(null);
    }
  }

  async function sync(source: PublicFeedSource) {
    if (busy || !source.enabled) return;
    setBusy(`sync-${source.id}`);
    setMessage('');
    try {
      const outcome = await cloudApi<SyncOutcome>(`/api/public-corpus/feeds/${source.id}/sync`, {
        method: 'POST',
        body: { metadata_limit: 50 },
      });
      replaceSource(outcome.source);
      setMessage(
        outcome.result === 'UPDATED'
          ? text('节目资料已更新。', 'Feed metadata updated.')
          : outcome.result === 'NOT_MODIFIED'
            ? text('没有新资料。', 'No metadata changes.')
            : outcome.error || text('本次未执行。', 'Sync was not run.'),
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : text('刷新失败', 'Sync failed'));
      await load();
    } finally {
      setBusy(null);
    }
  }

  async function toggle(source: PublicFeedSource) {
    if (busy) return;
    setBusy(`toggle-${source.id}`);
    setMessage('');
    try {
      replaceSource(
        await cloudApi<PublicFeedSource>(`/api/public-corpus/feeds/${source.id}`, {
          method: 'PATCH',
          body: { enabled: !source.enabled },
        }),
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : text('保存失败', 'Could not save'));
    } finally {
      setBusy(null);
    }
  }

  async function syncDue() {
    if (busy) return;
    setBusy('sync-due');
    setMessage('');
    try {
      const result = await cloudApi<{ count: number }>('/api/public-corpus/feeds/sync-due', {
        method: 'POST',
        body: { metadata_limit: 50, source_limit: 20 },
      });
      await load();
      setMessage(text(`已检查 ${result.count} 个到期来源。`, `Checked ${result.count} due sources.`));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : text('调度失败', 'Schedule failed'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="public-corpus-page">
      <header className="public-corpus-heading">
        <div>
          <span className="eyebrow">PUBLIC RSS</span>
          <h1>{text('公共语料来源', 'Public feed sources')}</h1>
        </div>
        <span>
          <AppIcon name="check" size={14} />
          {text('仅元数据', 'Metadata only')}
        </span>
      </header>

      <form className="public-corpus-add" onSubmit={register}>
        <AppIcon name="rss" size={17} />
        <input
          id="public-feed-source"
          value={sourceUrl}
          onChange={event => setSourceUrl(event.target.value)}
          placeholder={text('Apple Podcasts 或公开 RSS', 'Apple Podcasts or public RSS')}
          aria-label={text('播客来源', 'Podcast source')}
        />
        <button type="submit" disabled={!sourceUrl.trim() || busy !== null}>
          <AppIcon name="plus" size={16} />
          {text('登记', 'Add')}
        </button>
      </form>

      <div className="public-corpus-toolbar">
        <strong>
          {text('来源', 'Sources')} <span>{sources.length}</span>
        </strong>
        <button type="button" onClick={() => void syncDue()} disabled={busy !== null || !sources.some(source => source.enabled)}>
          <AppIcon name="clock" size={15} />
          {text('检查到期项', 'Check due')}
        </button>
      </div>

      <section className="public-corpus-list" aria-busy={loading}>
        {loading ? <p className="public-corpus-empty">{text('正在读取…', 'Loading…')}</p> : null}
        {!loading && !sources.length ? <p className="public-corpus-empty">{text('还没有公共 RSS 来源', 'No public feeds yet')}</p> : null}
        {sources.map(source => (
          <article key={source.id} className={source.enabled ? 'public-feed-row' : 'public-feed-row is-disabled'}>
            <span className={`public-feed-state is-${source.status.toLowerCase()}`} aria-label={source.status} />
            <div className="public-feed-copy">
              <div>
                <strong>{hostLabel(source.resolved_feed_url || source.source_url)}</strong>
                <code>{source.source_url}</code>
              </div>
              <small>
                {source.enabled ? source.status : text('已暂停', 'PAUSED')} · {text('上次', 'Last')} {dateTime(source.last_checked_at)} · HTTP{' '}
                {source.last_http_status ?? '—'}
                {source.etag || source.last_modified ? ` · ${text('条件缓存', 'conditional')}` : ''}
                {source.consecutive_failures ? ` · ${text('失败', 'failures')} ${source.consecutive_failures}` : ''}
              </small>
              {source.error_message ? <p>{source.error_message}</p> : null}
            </div>
            <div className="public-feed-actions">
              <button
                type="button"
                onClick={() => void sync(source)}
                disabled={busy !== null || !source.enabled}
                aria-label={text('刷新节目资料', 'Refresh feed metadata')}
              >
                <AppIcon className={busy === `sync-${source.id}` ? 'is-spinning' : ''} name="rotate-cw" size={16} />
              </button>
              <button
                type="button"
                onClick={() => void toggle(source)}
                disabled={busy !== null}
                aria-label={source.enabled ? text('暂停调度', 'Pause scheduling') : text('启用调度', 'Enable scheduling')}
              >
                <AppIcon name={source.enabled ? 'pause' : 'play'} size={15} />
              </button>
            </div>
          </article>
        ))}
      </section>
      {message ? <p className="public-corpus-message" role="status">{message}</p> : null}
    </main>
  );
}

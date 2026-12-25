import { useEffect, useState } from 'react';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { cloudApi } from '../cloud/cloud-client';

type Job = {
  id: string;
  episode_id?: number | null;
  kind: string;
  status: string;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  error_message?: string | null;
};

function formatJobDate(value: string, locale: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function DeviceJobs() {
  const { locale, text } = useLanguage();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    let requestController: AbortController | null = null;
    let timer: number | undefined;
    const isVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

    const clearPollTimer = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };

    const poll = async () => {
      clearPollTimer();
      if (!active || !isVisible()) return;
      requestController?.abort();
      const controller = new AbortController();
      requestController = controller;
      try {
        const list = await cloudApi<Job[]>('/api/jobs', { signal: controller.signal });
        if (active && !controller.signal.aborted) {
          setError('');
          setJobs(Array.isArray(list) ? list : []);
        }
      } catch (reason: unknown) {
        if (active && !controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : text('无法读取任务队列', 'Could not load jobs'));
        }
      } finally {
        if (requestController === controller) {
          requestController = null;
        }
        if (active && !controller.signal.aborted && isVisible()) {
          timer = window.setTimeout(() => {
            void poll();
          }, 3000);
        }
      }
    };

    const onVisibilityChange = () => {
      if (!active) return;
      if (isVisible()) {
        void poll();
      } else {
        clearPollTimer();
        requestController?.abort();
        requestController = null;
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    void poll();
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearPollTimer();
      requestController?.abort();
      requestController = null;
    };
  }, [text]);

  const statusLabels: Record<string, string> = {
    PENDING: '待处理',
    RUNNING: '处理中',
    RETRY_WAIT: '等待重试',
    SUCCEEDED: '已完成',
    FAILED: '失败',
    STALE: '已过期',
  };
  const kindLabels: Record<string, string> = {
    IMPORT_PODCAST: '导入播客',
    IMPORT_LOCAL_AUDIO: '导入本地音频',
    LOCAL_ASR_DRAFT: '本地快速转录',
    FAITHFUL_TRANSCRIPT_AGENT: '忠实转录审校',
    ASR_EPISODE_TRANSCRIPTION: '单集语音转录与 AI 处理',
    EPISODE_AI_PIPELINE: '单集 AI 知识提炼',
  };
  const statusLabel = (status: string) => (locale === 'en' ? status.replaceAll('_', ' ') : statusLabels[status] || status);
  const kindLabel = (kind: string) => (locale === 'en' ? kind.replaceAll('_', ' ') : kindLabels[kind] || kind.replaceAll('_', ' '));

  return (
    <div className="jobs-page">
      <section className="page-title-row">
        <div>
          <span className="eyebrow">{text('处理进度', 'Processing')}</span>
          <h1>{text('处理任务', 'Processing jobs')}</h1>
          <p>{text('查看云端导入、转录与 AI 审校后台任务状态。', 'Inspect cloud import, transcription, and AI review jobs.')}</p>
        </div>
        <div className="title-stat">
          <strong>{jobs.filter(job => ['PENDING', 'RUNNING'].includes(job.status)).length}</strong>
          <span>{text('进行中', 'Active')}</span>
        </div>
      </section>
      {error ? <div className="error-panel">{error}</div> : null}
      <div className="job-list">
        {jobs.map(job => (
          <article key={job.id}>
            <span className={`job-status ${job.status.toLowerCase()}`}>{statusLabel(job.status)}</span>
            <div>
              <strong>{kindLabel(job.kind)}</strong>
              <p>
                {job.episode_id ? text(`节目 #${job.episode_id} · `, `Episode #${job.episode_id} · `) : ''}
                {formatJobDate(job.created_at, locale)}
              </p>
              {job.error_message ? <small>{job.error_message}</small> : null}
            </div>
            <code>{job.id.slice(0, 10)}</code>
          </article>
        ))}
        {!jobs.length ? (
          <div className="empty-state">
            <strong>{text('暂无任务', 'No jobs yet')}</strong>
            <p>{text('从首页添加播客或在单集页面启动忠实审校。', 'Add a podcast from Home or start a faithful review from an episode.')}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

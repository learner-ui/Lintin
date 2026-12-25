import { useState } from 'react';
import {
  accountSource,
  accountStatus,
  adminActionLabel,
  adminTime,
  creditActionLabel,
  type AdminUserDetail,
} from './admin-users-client';
import type { UserAction } from './DeviceUserActionDialog';

function changeText(before: Record<string, string | number>, after: Record<string, string | number>) {
  const labels: Record<string, string> = { balance: '积分', role: '权限', status: '状态', sessions: '有效会话' };
  const value = (field: string, data: string | number | undefined) => {
    if (data === undefined) return '—';
    if (field === 'role') return data === 'admin' ? '管理员' : '普通用户';
    if (field === 'status') {
      return ({ active: '正常', disabled: '已禁用', invited: '待激活' } as Record<string, string>)[data] ?? data;
    }
    return data;
  };
  const changes = Object.keys(labels).filter(key => before[key] !== after[key]);
  return changes.length
    ? changes.map(key => `${labels[key]}：${value(key, before[key])} → ${value(key, after[key])}`).join('；')
    : '无状态变化';
}

export function DeviceUserDetail({
  detail,
  busy,
  onAction,
}: {
  detail: AdminUserDetail;
  busy: boolean;
  onAction: (action: UserAction) => void;
}) {
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const user = detail.user;

  return (
    <div className="member-account-detail">
      <dl className="member-account-facts">
        <div><dt>账号状态</dt><dd>{accountStatus(user.status)}</dd></div>
        <div><dt>注册来源</dt><dd>{accountSource(user.signup_source)}</dd></div>
        <div><dt>注册时间</dt><dd>{adminTime(user.created_at)}</dd></div>
        <div><dt>最近登录</dt><dd>{adminTime(user.last_login_at)}</dd></div>
        <div><dt>密码登录</dt><dd>{user.has_password ? '已设置' : '未设置'}</dd></div>
        <div><dt>有效会话</dt><dd>{user.sessions}</dd></div>
        <div><dt>24h处理任务 / 失败</dt><dd>{user.jobs_24h} / {user.failed_jobs_24h}</dd></div>
        <div><dt>24h AI 请求</dt><dd>{user.ai_runs_24h}</dd></div>
        <div><dt>24h扣费积分</dt><dd>{user.debited_24h}</dd></div>
      </dl>
      <p className="member-usage-note">扣费为近24小时扣款累计，退款另见流水；任务和请求次数供排查，不自动判定异常。</p>
      <div className="mobile-member-row-actions">
        <button type="button" className="settings-primary-button" disabled={busy} onClick={() => onAction('credits')}>管理积分</button>
        {user.can_disable ? (
          <button type="button" className="settings-danger-button" disabled={busy} onClick={() => onAction('disable')}>禁用账号</button>
        ) : null}
        {user.can_restore ? (
          <button type="button" className="settings-secondary-button" disabled={busy} onClick={() => onAction('restore')}>恢复账号</button>
        ) : null}
        {user.can_revoke_sessions ? (
          <button type="button" className="settings-secondary-button" disabled={busy} onClick={() => onAction('revoke_sessions')}>强制下线</button>
        ) : null}
        {user.can_change_role ? (
          <button type="button" className="settings-secondary-button" disabled={busy} onClick={() => onAction('role')}>调整权限</button>
        ) : null}
      </div>
      <div className="member-history">
        <button
          type="button"
          aria-expanded={creditsOpen}
          aria-controls={`member-credits-${user.id}`}
          onClick={() => setCreditsOpen(value => !value)}
        >
          积分流水 · 最近20条 <span aria-hidden="true">{creditsOpen ? '−' : '+'}</span>
        </button>
        {creditsOpen ? (
          <div id={`member-credits-${user.id}`}>
            {detail.credits.length ? (
              <ol>
                {detail.credits.map(item => (
                  <li key={item.id}>
                    <div>
                      <strong>{creditActionLabel(item.action_type)}</strong>
                      <span>{item.amount > 0 ? '+' : ''}{item.amount} · 余额 {item.balance_after}</span>
                    </div>
                    <small>{adminTime(item.created_at)}</small>
                  </li>
                ))}
              </ol>
            ) : (
              <p>暂无积分流水。</p>
            )}
          </div>
        ) : null}
        <button
          type="button"
          aria-expanded={auditOpen}
          aria-controls={`member-audit-${user.id}`}
          onClick={() => setAuditOpen(value => !value)}
        >
          管理记录 · 最近20条 <span aria-hidden="true">{auditOpen ? '−' : '+'}</span>
        </button>
        {auditOpen ? (
          <div id={`member-audit-${user.id}`}>
            {detail.audit.length ? (
              <ol>
                {detail.audit.map(item => (
                  <li key={item.id}>
                    <div>
                      <strong>{adminActionLabel(item.action)}</strong>
                      <span>{item.actor_user_id ? `管理员 #${item.actor_user_id}` : '已注销管理员'}</span>
                    </div>
                    <p>{item.reason}</p>
                    <small>{changeText(item.before, item.after)}</small>
                    <small>{adminTime(item.created_at)}</small>
                  </li>
                ))}
              </ol>
            ) : (
              <p>暂无管理记录。</p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

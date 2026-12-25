import { useState } from 'react';
import { AppIcon } from '../../../../web/components/AppIcon';
import {
  accountSource,
  accountStatus,
  adminActionLabel,
  adminTime,
  type AdminUser,
  type UserQuery,
} from './admin-users-client';
import { useAdminUsers } from './use-admin-users';
import { DeviceUserDetail } from './DeviceUserDetail';
import { DeviceUserActionDialog, type UserAction } from './DeviceUserActionDialog';
import './member-settings.css';

export function DeviceMemberSettings() {
  const model = useAdminUsers();
  const { page, query, loading, error, selected, detail } = model;
  const [notice, setNotice] = useState('');
  const [action, setAction] = useState<{ user: AdminUser; action: UserAction } | null>(null);
  const summary = page?.summary;
  const pages = page ? Math.max(1, Math.ceil(page.total / page.page_size)) : 1;

  return (
    <div className="member-management">
      <section className="settings-panel">
        <div className="member-management-heading">
          <h2>服务器用户</h2>
          <button type="button" className="settings-secondary-button" disabled={loading} onClick={model.refresh}>
            <AppIcon name="refresh-ccw" size={16} />
            刷新
          </button>
        </div>
        {summary ? (
          <dl className="member-summary">
            <div><dt>全部账号</dt><dd>{summary.total}</dd></div>
            <div><dt>正常</dt><dd>{summary.active}</dd></div>
            <div><dt>已禁用</dt><dd>{summary.disabled}</dd></div>
            <div><dt>待激活</dt><dd>{summary.invited}</dd></div>
            <div><dt>24h注册</dt><dd>{summary.registered_24h}</dd></div>
          </dl>
        ) : null}
        <div className="member-search-toolbar">
          <label className="member-search">
            <span>搜索用户</span>
            <input
              type="search"
              value={query.q}
              maxLength={100}
              placeholder="邮箱、昵称或用户 ID"
              onChange={event => model.updateQuery({ q: event.target.value })}
            />
          </label>
          <label>
            <span>状态</span>
            <select aria-label="状态" value={query.status} onChange={event => model.updateQuery({ status: event.target.value as UserQuery['status'] })}>
              <option value="all">全部状态</option>
              <option value="active">正常</option>
              <option value="disabled">已禁用</option>
              <option value="invited">待激活</option>
            </select>
          </label>
          <label>
            <span>权限</span>
            <select aria-label="权限" value={query.role} onChange={event => model.updateQuery({ role: event.target.value as UserQuery['role'] })}>
              <option value="all">全部权限</option>
              <option value="member">普通用户</option>
              <option value="admin">管理员</option>
            </select>
          </label>
          <label>
            <span>注册来源</span>
            <select aria-label="注册来源" value={query.source} onChange={event => model.updateQuery({ source: event.target.value as UserQuery['source'] })}>
              <option value="all">全部来源</option>
              <option value="self_signup">自主注册</option>
              <option value="admin_invite">管理员创建</option>
              <option value="legacy">历史账号</option>
            </select>
          </label>
          <label>
            <span>排序</span>
            <select aria-label="排序" value={query.sort} onChange={event => model.updateQuery({ sort: event.target.value as UserQuery['sort'] })}>
              <option value="created">最近注册</option>
              <option value="usage">24h扣费最多</option>
              <option value="credits">积分余额最多</option>
            </select>
          </label>
        </div>
      </section>

      {notice ? <p className="settings-demo-message mobile-member-message" role="status">{notice}</p> : null}
      {error ? (
        <div className="settings-demo-message mobile-member-message is-error" role="alert">
          {error} <button className="settings-secondary-button" type="button" onClick={model.refresh}>重试</button>
        </div>
      ) : null}

      <section className="settings-panel" aria-busy={loading}>
        <div className="settings-panel-heading">
          <h2>用户列表</h2>
          <p role="status">{loading ? '正在读取用户…' : page ? `找到 ${page.total} 个账号` : '尚未读取用户'}</p>
        </div>
        {page?.users.length ? (
          <div className="member-list">
            {page.users.map(user => (
              <article className="member-row" key={user.id} data-user-id={user.id} data-status={user.status}>
                <div className="member-row-heading">
                  <div className="member-identity">
                    <h3>{user.display_name || user.email}</h3>
                    <p>{user.display_name ? `${user.email} · ` : ''}#{user.id} · {accountSource(user.signup_source)}</p>
                    <div className="member-labels">
                      <span>{accountStatus(user.status)}</span>
                      <span>{user.role === 'admin' ? '管理员' : '普通用户'}</span>
                      {user.is_self ? <span>当前账号</span> : null}
                    </div>
                  </div>
                  <div className="member-row-end">
                    <strong>{user.balance} 积分</strong>
                    <button
                      type="button"
                      className="settings-secondary-button"
                      disabled={loading}
                      aria-expanded={selected === user.id}
                      aria-controls={`member-detail-${user.id}`}
                      onClick={() => model.selectUser(selected === user.id ? null : user.id)}
                    >
                      {selected === user.id ? '收起' : '查看 / 管理'}
                    </button>
                  </div>
                </div>
                <p className="member-row-meta">
                  最近登录 {adminTime(user.last_login_at)} · 24h扣费 {user.debited_24h} · 处理任务 {user.jobs_24h}
                </p>
                {selected === user.id ? (
                  <div id={`member-detail-${user.id}`} aria-busy={model.detailLoading}>
                    {model.detailError ? (
                      <p role="alert">
                        {model.detailError}{' '}
                        <button type="button" className="settings-secondary-button" onClick={model.refresh}>重试读取</button>
                      </p>
                    ) : null}
                    {!detail && model.detailLoading ? <p role="status">正在读取用户详情…</p> : null}
                    {detail?.user.id === user.id ? (
                      <DeviceUserDetail detail={detail} busy={model.detailLoading || loading} onAction={next => setAction({ user: detail.user, action: next })} />
                    ) : null}
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        ) : !loading && page ? (
          <p className="member-empty">没有符合条件的账号。</p>
        ) : null}
        {page ? (
          <nav className="member-pagination" aria-label="用户列表分页">
            <button type="button" className="settings-secondary-button" disabled={loading || page.page <= 1} onClick={() => model.updateQuery({ page: page.page - 1 })}>上一页</button>
            <span>{page.page} / {pages}</span>
            <button type="button" className="settings-secondary-button" disabled={loading || page.page >= pages} onClick={() => model.updateQuery({ page: page.page + 1 })}>下一页</button>
          </nav>
        ) : null}
      </section>

      {action ? (
        <DeviceUserActionDialog
          user={action.user}
          action={action.action}
          onClose={() => setAction(null)}
          onApplied={result => {
            setNotice(`${action.user.email}：${adminActionLabel(action.action)}已完成${result.replayed ? '（已核对原操作结果）' : ''}。`);
            model.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

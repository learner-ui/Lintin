import { useRef, useState } from 'react';
import { LibraryConfirmationDialog } from '../../../../web/components/LibraryConfirmationDialog';
import {
  adminActionLabel,
  manageAdminUser,
  type AdminActionBody,
  type AdminActionResult,
  type AdminUser,
} from './admin-users-client';

export type UserAction = AdminActionBody['action'];

export function DeviceUserActionDialog({
  user,
  action,
  onClose,
  onApplied,
}: {
  user: AdminUser;
  action: UserAction;
  onClose: () => void;
  onApplied: (result: AdminActionResult) => void;
}) {
  const [mode, setMode] = useState<'add' | 'deduct' | 'set'>('add');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [role, setRole] = useState<AdminUser['role']>(user.role === 'admin' ? 'member' : 'admin');
  const requestId = useRef<string | null>(null);
  const amount = /^\d{1,7}$/.test(value) ? Number(value) : Number.NaN;
  const after = mode === 'set' ? amount : user.balance + (mode === 'add' ? amount : -amount);
  const validAmount =
    Number.isSafeInteger(amount) &&
    amount <= 1_000_000 &&
    (mode === 'set' ? amount >= 0 : amount > 0) &&
    after >= 0 &&
    after <= 1_000_000;

  const descriptions: Record<UserAction, string> = {
    credits: `调整 ${user.email} 的积分，当前余额 ${user.balance}。`,
    disable: `禁用 ${user.email}，立即撤销其登录会话并阻止新请求。已经开始的处理任务不会被强制中断。`,
    restore: `恢复 ${user.email} 的登录权限，保留原有积分和资料，需要重新登录。`,
    revoke_sessions: `让 ${user.email} 的所有登录会话失效。账号保持正常，可以重新登录。`,
    role: `调整 ${user.email} 的权限。管理员可管理用户、积分及服务配置；操作后该账号需要重新登录。`,
  };

  return (
    <LibraryConfirmationDialog
      title={adminActionLabel(action)}
      description={descriptions[action]}
      confirmLabel="确认操作"
      pendingLabel="正在提交…"
      appearance="default"
      destructive={
        action === 'disable' ||
        action === 'revoke_sessions' ||
        (action === 'role' && role === 'member') ||
        (action === 'credits' && after < user.balance)
      }
      confirmDisabled={!reason.trim() || (action === 'credits' && !validAmount)}
      onClose={onClose}
      onConfirm={async signal => {
        requestId.current ??= crypto.randomUUID();
        const body: AdminActionBody = {
          request_id: requestId.current,
          action,
          reason: reason.trim(),
          expected_created_at: user.created_at,
          expected_status: user.status,
          expected_role: user.role,
        };
        if (action === 'credits') Object.assign(body, { mode, amount, expected_balance: user.balance });
        if (action === 'role') body.role = role;
        setSubmitting(true);
        try {
          const result = await manageAdminUser(user.id, body, signal);
          if (!signal.aborted) onApplied(result);
        } finally {
          if (!signal.aborted) setSubmitting(false);
        }
      }}
    >
      <fieldset className="member-action-fields" disabled={submitting}>
        {action === 'credits' ? (
          <>
            <label>
              <span>调整方式</span>
              <select aria-label="调整方式" value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
                <option value="add">增加积分</option>
                <option value="deduct">扣减积分</option>
                <option value="set">设定余额</option>
              </select>
            </label>
            <label>
              <span>{mode === 'set' ? '新的余额' : '积分数量'}</span>
              <input inputMode="numeric" value={value} onChange={event => setValue(event.target.value)} autoComplete="off" />
            </label>
            {validAmount ? (
              <p>操作后余额：{after} 积分{mode !== 'set' ? '（以提交时的实际余额为准）' : ''}</p>
            ) : null}
          </>
        ) : null}
        {action === 'role' ? (
          <label>
            <span>账号权限</span>
            <select aria-label="账号权限" value={role} onChange={event => setRole(event.target.value as typeof role)}>
              <option value="member">普通用户</option>
              <option value="admin">管理员</option>
            </select>
          </label>
        ) : null}
        <label>
          <span>操作原因（必填）</span>
          <textarea
            value={reason}
            maxLength={200}
            rows={3}
            onChange={event => setReason(event.target.value)}
            placeholder="例如：补发积分、用户申诉通过、异常调用核实"
          />
        </label>
      </fieldset>
    </LibraryConfirmationDialog>
  );
}

import { cloudApi } from '../cloud/cloud-client';

export type AdminUser = {
  id: number;
  email: string;
  display_name?: string | null;
  status: 'active' | 'disabled' | 'invited';
  role: 'admin' | 'member';
  signup_source: 'legacy' | 'admin_invite' | 'self_signup';
  created_at: string;
  last_login_at: string | null;
  has_password: boolean;
  sessions: number;
  balance: number;
  jobs_24h: number;
  failed_jobs_24h: number;
  ai_runs_24h: number;
  debited_24h: number;
  is_self: boolean;
  can_disable: boolean;
  can_restore: boolean;
  can_revoke_sessions: boolean;
  can_change_role: boolean;
};

export type AdminUserPage = {
  users: AdminUser[];
  total: number;
  page: number;
  page_size: number;
  summary: {
    total: number;
    active: number;
    disabled: number;
    invited: number;
    registered_24h: number;
  };
};

export type AdminCreditEntry = {
  id: number;
  action_type: string;
  amount: number;
  balance_after: number;
  created_at: string;
};

export type AdminAuditEntry = {
  id: number;
  action: string;
  actor_user_id: number | null;
  reason: string;
  before: Record<string, string | number>;
  after: Record<string, string | number>;
  created_at: string;
};

export type AdminUserDetail = {
  user: AdminUser;
  credits: AdminCreditEntry[];
  audit: AdminAuditEntry[];
};

export type AdminActionBody = {
  request_id: string;
  action: 'credits' | 'disable' | 'restore' | 'revoke_sessions' | 'role';
  reason: string;
  expected_created_at: string;
  expected_status: AdminUser['status'];
  expected_role: AdminUser['role'];
  mode?: 'add' | 'deduct' | 'set';
  amount?: number;
  expected_balance?: number;
  role?: AdminUser['role'];
};

export type AdminActionResult = {
  user_id: number;
  balance: number;
  replayed?: boolean;
};

export type UserQuery = {
  q: string;
  status: 'all' | AdminUser['status'];
  role: 'all' | AdminUser['role'];
  source: 'all' | AdminUser['signup_source'];
  sort: 'created' | 'credits' | 'usage';
  page: number;
};

export const initialUserQuery: UserQuery = {
  q: '',
  status: 'all',
  role: 'all',
  source: 'all',
  sort: 'created',
  page: 1,
};

function userShape(value: unknown): value is AdminUser {
  const user = value as AdminUser | null;
  return Boolean(
    user &&
    Number.isInteger(user.id) &&
    typeof user.email === 'string' &&
    ['active', 'disabled', 'invited'].includes(user.status) &&
    ['admin', 'member'].includes(user.role) &&
    Number.isInteger(user.balance) &&
    typeof user.can_disable === 'boolean',
  );
}

export async function loadAdminUsers(query: UserQuery, signal: AbortSignal): Promise<AdminUserPage> {
  const params = new URLSearchParams({ ...query, page: String(query.page), page_size: '20' });
  const value = await cloudApi<unknown>(`/api/admin/users?${params}`, { signal });
  const page = value as AdminUserPage | null;
  if (!page || !Array.isArray(page.users) || !page.users.every(userShape) || !Number.isInteger(page.total) || !page.summary) {
    throw new Error('用户列表格式异常，请重试。');
  }
  return page;
}

export async function loadAdminUser(id: number, signal: AbortSignal): Promise<AdminUserDetail> {
  const value = await cloudApi<unknown>(`/api/admin/users/${id}`, { signal });
  const detail = value as AdminUserDetail | null;
  if (!detail || !userShape(detail.user) || detail.user.id !== id || !Array.isArray(detail.credits) || !Array.isArray(detail.audit)) {
    throw new Error('用户详情格式异常，请重试。');
  }
  return detail;
}

export async function manageAdminUser(id: number, body: AdminActionBody, signal: AbortSignal): Promise<AdminActionResult> {
  const value = await cloudApi<unknown>(`/api/admin/users/${id}/actions`, {
    method: 'POST',
    body,
    signal,
  });
  const result = value as AdminActionResult | null;
  if (!result || result.user_id !== id || !Number.isInteger(result.balance)) {
    throw new Error('操作结果暂时无法确认，请重试。');
  }
  return result;
}

export function accountStatus(status: AdminUser['status']) {
  return { active: '正常', disabled: '已禁用', invited: '待激活' }[status];
}

export function accountSource(source: AdminUser['signup_source']) {
  return { legacy: '历史账号', admin_invite: '管理员创建', self_signup: '自主注册' }[source];
}

export function adminActionLabel(action: string) {
  return (
    {
      credits: '调整积分',
      disable: '禁用账号',
      restore: '恢复账号',
      revoke_sessions: '强制下线',
      role: '调整权限',
      invite: '创建账号',
    } as Record<string, string>
  )[action] ?? action;
}

export function creditActionLabel(action: string) {
  return (
    {
      initial_grant: '初始积分',
      daily_checkin: '签到',
      transcribe_process: '节目处理',
      read_unlock: '解锁内容',
      first_publisher_rebate: '处理返还',
      manual_adjustment: '调整 / 退款',
      ask_question: '问答',
      ai_feature_use: 'AI 功能',
    } as Record<string, string>
  )[action] ?? action;
}

export function adminTime(value: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

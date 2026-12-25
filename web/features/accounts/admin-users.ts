import { api, ApiError } from "../../lib/api";
import type { components } from "../../lib/generated/openapi";

export type AdminUser = components["schemas"]["AdminUser"];
export type AdminUserPage = components["schemas"]["AdminUserPage"];
export type AdminUserDetail = components["schemas"]["AdminUserDetail"];
export type AdminActionBody = components["schemas"]["AdminActionBody"];
export type AdminActionResult = components["schemas"]["AdminActionResult"];
export type UserQuery = { q: string; status: "all" | AdminUser["status"]; role: "all" | AdminUser["role"]; source: "all" | AdminUser["signup_source"]; sort: "created" | "credits" | "usage"; page: number };
export const initialUserQuery: UserQuery = { q: "", status: "all", role: "all", source: "all", sort: "created", page: 1 };

function userShape(value: unknown): value is AdminUser {
  const user = value as AdminUser | null;
  return Boolean(user && Number.isInteger(user.id) && typeof user.email === "string"
    && ["active", "disabled", "invited"].includes(user.status) && ["admin", "member"].includes(user.role)
    && Number.isInteger(user.balance) && typeof user.can_disable === "boolean");
}

export function loadAdminUsers(query: UserQuery, signal: AbortSignal) {
  const params = new URLSearchParams({ ...query, page: String(query.page), page_size: "20" });
  return api<AdminUserPage>(`/api/admin/users?${params}`, { signal }, value => {
    const page = value as AdminUserPage | null;
    if (!page || !Array.isArray(page.users) || !page.users.every(userShape) || !Number.isInteger(page.total) || !page.summary) throw new Error("用户列表格式异常，请重试。");
    return page;
  });
}

export function loadAdminUser(id: number, signal: AbortSignal) {
  return api<AdminUserDetail>(`/api/admin/users/${id}`, { signal }, value => {
    const detail = value as AdminUserDetail | null;
    if (!detail || !userShape(detail.user) || detail.user.id !== id || !Array.isArray(detail.credits) || !Array.isArray(detail.audit)) throw new Error("用户详情格式异常，请重试。");
    return detail;
  });
}

export async function manageAdminUser(id: number, body: AdminActionBody, signal: AbortSignal) {
  try {
    return await api<AdminActionResult>(`/api/admin/users/${id}/actions`, { method: "POST", body: JSON.stringify(body), signal }, value => {
      const result = value as AdminActionResult | null;
      if (!result || result.user_id !== id || !Number.isInteger(result.balance)) throw new Error("操作结果暂时无法确认，请重试。");
      return result;
    });
  } catch (error) {
    if (!signal.aborted && (!(error instanceof ApiError) || error.status >= 500)) {
      throw new Error("暂时无法确认操作结果，可以直接重试。若关闭窗口，请先刷新并核对流水。");
    }
    throw error;
  }
}

export function accountStatus(status: AdminUser["status"]) {
  return { active: "正常", disabled: "已禁用", invited: "待激活" }[status];
}
export function accountSource(source: AdminUser["signup_source"]) {
  return { legacy: "历史账号", admin_invite: "管理员创建", self_signup: "自主注册" }[source];
}
export function adminActionLabel(action: string) {
  return ({ credits: "调整积分", disable: "禁用账号", restore: "恢复账号", revoke_sessions: "强制下线", role: "调整权限", invite: "创建账号" } as Record<string, string>)[action] ?? action;
}
export function creditActionLabel(action: string) {
  return ({ initial_grant: "初始积分", daily_checkin: "签到", transcribe_process: "节目处理", read_unlock: "解锁内容", first_publisher_rebate: "处理返还", manual_adjustment: "调整 / 退款", ask_question: "问答", ai_feature_use: "AI 功能" } as Record<string, string>)[action] ?? action;
}
export function adminTime(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

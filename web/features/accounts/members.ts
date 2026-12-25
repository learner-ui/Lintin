/** One hosted account as the admin member list shows it (ADR 0001). */
export type Member = {
  id: number;
  email: string;
  role: "admin" | "member";
  status: "invited" | "active" | "disabled";
  created_at: string;
  last_login_at: string | null;
};

export type MemberRow = Member & { balance: number | null };

/** New beta testers start with this many credits (user decision 2026-10-29). */
export const DEFAULT_INVITE_CREDITS = 1000;

/** Admins first, then active, invited and disabled members, newest first within each. */
export function sortMembers<T extends Member>(members: T[]): T[] {
  const rank = (member: Member) => (member.role === "admin" ? 0 : { active: 1, invited: 2, disabled: 3 }[member.status]);
  return [...members].sort((a, b) => rank(a) - rank(b) || b.created_at.localeCompare(a.created_at));
}

export function memberStatusLabel(member: Member, text: (zh: string, en: string) => string): string {
  if (member.status === "disabled") return text("已停用", "Disabled");
  if (member.status === "invited") return text("已邀请，未登录", "Invited");
  return text("已登录", "Active");
}

/** A plausible address; the server normalizes and validates it again. */
export function validInviteEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) && value.trim().length <= 254;
}

export function validCredits(value: string): number | null {
  if (!/^\d{1,7}$/.test(value.trim())) return null;
  const amount = Number(value);
  return amount <= 1_000_000 ? amount : null;
}

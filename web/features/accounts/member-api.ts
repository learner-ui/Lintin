import { api } from "../../lib/api";
import { sortMembers, type Member, type MemberRow } from "./members";

export async function loadMembers(signal?: AbortSignal): Promise<MemberRow[]> {
  const [{ users }, { balances }] = await Promise.all([
    api<{ users: Member[] }>("/api/admin/users", { signal }),
    api<{ balances: Record<string, number> }>("/api/admin/credits", { signal }),
  ]);
  return sortMembers(users.map((user) => ({ ...user, balance: balances[String(user.id)] ?? null })));
}

export async function inviteMember(email: string, credits: number): Promise<Member> {
  const { user } = await api<{ user: Member }>("/api/admin/users", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  await setMemberCredits(user.id, credits, "内测体验积分");
  return user;
}

/** Inviting a disabled address again restores its access; its balance is kept. */
export async function restoreMember(member: Member): Promise<void> {
  await api("/api/admin/users", { method: "POST", body: JSON.stringify({ email: member.email, role: member.role }) });
}

export async function disableMember(email: string): Promise<void> {
  await api("/api/admin/users/disable", { method: "POST", body: JSON.stringify({ email }) });
}

export async function setMemberCredits(userId: number, balance: number, reason = "管理员调整"): Promise<number> {
  const result = await api<{ balance: number }>(`/api/admin/users/${userId}/credits`, {
    method: "POST",
    body: JSON.stringify({ balance, reason }),
  });
  return result.balance;
}

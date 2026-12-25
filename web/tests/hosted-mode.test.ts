import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node type-stripping requires explicit extensions.
import { isLoginRequired, loginUrl, providerSettingsVisible, safeNextPath } from "../features/accounts/hosted-mode.ts";
// @ts-expect-error Node type-stripping requires explicit extensions.
import { formatRetention, formatSpace } from "../features/accounts/upload-space.ts";
// @ts-expect-error Node type-stripping requires explicit extensions.
import { creditsUpdate, fetchCredits } from "../features/accounts/credits.ts";
// @ts-expect-error Node type-stripping requires explicit extensions.
import { memberStatusLabel, sortMembers, validCredits, validInviteEmail } from "../features/accounts/members.ts";
// @ts-expect-error Node type-stripping requires explicit extensions.
import { sessionCapabilities } from "../features/accounts/session-capabilities.ts";

test("post-login destinations stay inside the app", () => {
  assert.equal(safeNextPath("/dashboard/episodes/8612?view=updates"), "/dashboard/episodes/8612?view=updates");
  for (const unsafe of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "dashboard", "/login", "/login?next=/x"]) {
    assert.equal(safeNextPath(unsafe), "/dashboard/home", String(unsafe));
  }
});

test("login URLs carry an encoded, sanitized return path", () => {
  assert.equal(loginUrl("/dashboard/ask?q=a&b"), "/login?next=%2Fdashboard%2Fask%3Fq%3Da%26b");
  assert.equal(loginUrl("//evil.example"), "/login?next=%2Fdashboard%2Fhome");
});

test("only the session gate's 401 expires identity, never quota or permission errors", () => {
  assert.equal(isLoginRequired(401, { detail: "请先登录。", login_required: true }), true);
  assert.equal(isLoginRequired(401, { detail: "验证码无效或已过期。" }), false);
  assert.equal(isLoginRequired(403, { login_required: true }), false);
  assert.equal(isLoginRequired(402, { login_required: true }), false);
  assert.equal(isLoginRequired(500, { login_required: true }), false);
  assert.equal(isLoginRequired(401, null), false);
});

test("unconfirmed identity can browse public data but cannot request personal data", () => {
  assert.deepEqual(sessionCapabilities("loading"), { personal: false, publicOnly: true, identityPending: true });
  assert.deepEqual(sessionCapabilities("guest"), { personal: false, publicOnly: true, identityPending: false });
  for (const mode of ["local", "member"] as const) {
    assert.deepEqual(sessionCapabilities(mode), { personal: true, publicOnly: false, identityPending: false });
  }
});

test("upload space reads in the units people expect", () => {
  assert.equal(formatSpace(0), "0 KB");
  assert.equal(formatSpace(300 * 1024), "300 KB");
  assert.equal(formatSpace(100 * 1024 * 1024), "100 MB");
  assert.equal(formatSpace(5 * 1024 ** 3), "5 GB");
  assert.equal(formatSpace(1.5 * 1024 ** 3), "1.5 GB");
});

test("retention reads as months when it is a whole number of months", () => {
  assert.equal(formatRetention(90, "zh"), "3 个月");
  assert.equal(formatRetention(30, "en"), "1 month");
  assert.equal(formatRetention(45, "zh"), "45 天");
  assert.equal(formatRetention(1, "en"), "1 day");
});

test("credit updates are read only from the check-in event detail", () => {
  const credits = { user_id: 1, balance: 101, total_earned: 101, total_spent: 0, last_checkin_date: "2026-10-28", checked_in_today: true };
  assert.deepEqual(creditsUpdate(new CustomEvent("pnlab:credits-updated", { detail: { credits } })), { credits });
  assert.equal(creditsUpdate(new CustomEvent("pnlab:credits-updated")), null);
  assert.equal(creditsUpdate(new Event("pnlab:credits-updated")), null);
});

test("a failed balance load leaves the shown balance alone", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const body = { credits: { balance: 98 }, checkin_dates: ["2026-10-27"] };
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200 });
  assert.deepEqual(await fetchCredits(), body);
  globalThis.fetch = async () => new Response("{}", { status: 500 });
  assert.equal(await fetchCredits(), null);
  globalThis.fetch = async () => { throw new TypeError("network down"); };
  assert.equal(await fetchCredits(), null);
});

test("only hosted admins and local users see provider settings", () => {
  assert.equal(providerSettingsVisible(false, undefined), true);
  assert.equal(providerSettingsVisible(true, "admin"), true);
  assert.equal(providerSettingsVisible(true, "member"), false);
  assert.equal(providerSettingsVisible(true, undefined), false);
});

test("members list admins first, then active, invited and disabled accounts", () => {
  const member = (id: number, role: "admin" | "member", status: "invited" | "active" | "disabled", created: string) =>
    ({ id, email: `${id}@example.com`, role, status, created_at: created, last_login_at: null });
  const sorted = sortMembers([
    member(2, "member", "disabled", "2026-10-29T03"),
    member(3, "member", "invited", "2026-10-29T02"),
    member(4, "member", "active", "2026-10-29T01"),
    member(1, "admin", "active", "2026-10-25T00"),
    member(5, "member", "invited", "2026-10-29T04"),
  ]);
  assert.deepEqual(sorted.map((item) => item.id), [1, 4, 5, 3, 2]);
  const zh = (chinese: string) => chinese;
  assert.equal(memberStatusLabel(sorted[2], zh), "已邀请，未登录");
  assert.equal(memberStatusLabel(sorted[4], zh), "已停用");
});

test("invite input accepts real addresses and whole-number credits only", () => {
  assert.equal(validInviteEmail(" tester@example.com "), true);
  for (const bad of ["", "tester", "a@b", "a b@c.com"]) assert.equal(validInviteEmail(bad), false, bad);
  assert.equal(validCredits("1000"), 1000);
  assert.equal(validCredits("0"), 0);
  for (const bad of ["", "-5", "1.5", "1e3", "10000000"]) assert.equal(validCredits(bad), null, bad);
});

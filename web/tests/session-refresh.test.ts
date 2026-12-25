import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node type stripping requires an explicit extension.
import { SessionRefresh, sameSession } from "../features/accounts/session-refresh.ts";
import type { SessionState } from "../features/accounts/session";

const member: SessionState = { status: "signed-in", user: { id: 1, email: "test@example.test", role: "member", status: "active", created_at: "one" } };

test("focus/visibility bursts share one identity request; expiry hints revalidate", async () => {
  let calls = 0;
  let resolve!: (state: SessionState) => void;
  const states: SessionState[] = [];
  const checks = new SessionRefresh(() => { calls++; return new Promise(r => { resolve = r; }); }, s => states.push(s), () => {});
  const pending = checks.refresh();
  for (let i = 0; i < 10; i++) void checks.refresh();
  assert.equal(calls, 1);
  resolve(member); await pending;
  await checks.refresh(); assert.equal(calls, 1);
  const expiry = checks.refresh(true);
  assert.deepEqual(states, [member], "a 401 hint does not log out the user");
  resolve({ status: "signed-out" }); await expiry;
  assert.equal(states.at(-1)?.status, "signed-out");
  checks.dispose();
});

test("temporary failures never create a guest identity and retries are bounded", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let calls = 0, errors = 0;
  const states: SessionState[] = [];
  const checks = new SessionRefresh(async () => { calls++; throw Error("offline"); }, s => states.push(s), () => errors++);
  await checks.refresh();
  t.mock.timers.tick(1000); await checks.refresh();
  t.mock.timers.tick(2000); await checks.refresh();
  t.mock.timers.tick(60000);
  assert.equal(calls, 3); assert.equal(errors, 3);
  assert.deepEqual(states, []);
  checks.dispose();
});

test("disposing cancels retries and discards late session responses", async () => {
  let signal!: AbortSignal, resolve!: (state: SessionState) => void;
  const states: SessionState[] = [];
  const checks = new SessionRefresh(s => { signal = s; return new Promise(r => { resolve = r; }); }, s => states.push(s), () => {});
  const pending = checks.refresh(); checks.dispose();
  assert.equal(signal.aborted, true);
  resolve(member); await pending;
  assert.deepEqual(states, []);
});

test("an expiry arriving during an older check triggers one fresh check", async () => {
  let calls = 0;
  let resolve!: (state: SessionState) => void;
  const checks = new SessionRefresh(() => { calls++; return new Promise(r => { resolve = r; }); }, () => {}, () => {});
  const first = checks.refresh();
  void checks.refresh(true); void checks.refresh(true);
  resolve(member); await first;
  assert.equal(calls, 2);
  checks.dispose(); resolve(member);
});

test("same account reads preserve component state but actual identity changes reset it", () => {
  assert.equal(sameSession(member, structuredClone(member)), true);
  assert.equal(sameSession(member, { status: "signed-out" }), false);
  assert.equal(sameSession(member, { ...member, user: { ...member.user, created_at: "recreated" } }), false);
});

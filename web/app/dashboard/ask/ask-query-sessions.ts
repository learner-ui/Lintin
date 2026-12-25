import type { AskAnswer, AskSource } from "./ask-types";

export type AskQuerySession<A = AskAnswer<AskSource>> = {
  question: string; promise: Promise<A>; abort: () => void; attach: () => () => void;
};

/** Shared route-handoff lifecycle; each platform owns its transport and authorization. */
export function createAskQuerySessions<Provider, A extends AskAnswer<AskSource> = AskAnswer<AskSource>>(run: (question: string, provider: Provider, signal: AbortSignal) => Promise<A>) {
let currentSession: AskQuerySession<A> | null = null;

function startAskQuery(question: string, providerId: Provider): AskQuerySession<A> {
  currentSession?.abort();
  const controller = new AbortController();
  let readers = 0;
  let settled = false;
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  const promise = run(question, providerId, controller.signal).finally(() => { settled = true; });
  const session: AskQuerySession<A> = {
    question,
    promise,
    abort: () => controller.abort(),
    attach: () => {
      if (leaveTimer) { clearTimeout(leaveTimer); leaveTimer = null; }
      readers++;
      return () => {
        readers--;
        if (readers === 0 && !settled) {
          // StrictMode remounts the route once in development. Cancel only if
          // the user has actually left the result page.
          leaveTimer = setTimeout(() => { if (readers === 0 && !settled) controller.abort(); }, 200);
        }
      };
    },
  };
  // The result route may mount after a fast request rejects.
  void session.promise.catch(() => undefined);
  currentSession = session;
  return session;
}

function getAskQuerySession(question: string): AskQuerySession<A> | null {
  return currentSession?.question === question ? currentSession : null;
}

function cancelAskQuery(question: string): void {
  if (currentSession?.question !== question) return;
  currentSession.abort();
  currentSession = null;
}

return { startAskQuery, getAskQuerySession, cancelAskQuery };
}

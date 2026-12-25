import { api } from "../../../lib/api";
import { validateAskResultResponse } from "../../../lib/api-response-validators";
import type { AskAnswer, AskSource } from "./ask-types";
import { createAskQuerySessions } from "./ask-query-sessions";
export type { AskQuerySession } from "./ask-query-sessions";

export const { startAskQuery, getAskQuerySession, cancelAskQuery } = createAskQuerySessions<number | null>((question, providerId, signal) =>
  api<AskAnswer<AskSource>>("/api/ask", { method: "POST", body: JSON.stringify({ question, provider_id: providerId, context: [] }), signal }, validateAskResultResponse));

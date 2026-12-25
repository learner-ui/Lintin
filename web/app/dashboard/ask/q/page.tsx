import { AskQueryPageClient } from "./ask-query-page-client";

export default async function AskQueryPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const question = typeof q === "string" ? q.slice(0, 500).trim() : "";
  return <AskQueryPageClient question={question} />;
}

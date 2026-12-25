import AnswerWorkspace from "./answer-workspace";

export default async function AnswerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AnswerWorkspace key={id} runId={id} />;
}

"use client";

import { useMemo, useState, type FormEvent } from "react";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import type { AIRun } from "./ask-types";

export function AskHistorySurface({ runs, loading, error }: { runs: AIRun[]; loading: boolean; error: string }) {
  const { locale, text } = useLanguage();
  const [query, setQuery] = useState("");
  const visibleRuns = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return runs;
    return runs.filter((run) => (run.question || "").toLocaleLowerCase().includes(normalized));
  }, [query, runs]);

  function submitSearch(event: FormEvent) {
    event.preventDefault();
  }

  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }), [locale]);

  return (
    <main className="ask-history-page">
      <form className="ask-history-search" onSubmit={submitSearch} role="search">
        <span><AppIcon name="search" size={18} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={text("搜索", "Search")} aria-label={text("搜索问答历史", "Search question history")} disabled={loading} /></span>
        <button type="submit" aria-label={text("提交搜索", "Submit search")} disabled={loading}><AppIcon name="search" size={17} /></button>
      </form>

      <section className="ask-history-results" aria-live="polite">
        {loading ? <div className="ask-history-skeleton" role="status" aria-label={text("正在加载问答历史", "Loading question history")}><i /><b /><i /><b /></div> : null}
        {error ? <p className="ask-history-status is-error" role="alert">{error}</p> : null}
        {!loading && !error && !visibleRuns.length ? <div className="ask-history-empty">
          <AppIcon name="list-x" size={32} />
          <p className="ask-history-status">{query ? text("没有匹配的问题。", "No matching questions.") : text("还没有问答历史。", "No question history yet.")}</p>
        </div> : null}
        {!loading && !error ? visibleRuns.map((run) => <Link className="ask-history-row" href={`/dashboard/answer/${encodeURIComponent(run.id)}`} key={run.id}>
          <span><AppIcon name="ask-question" size={16} />{dateFormatter.format(new Date(run.started_at))}</span>
          <strong>{run.question}</strong>
        </Link>) : null}
      </section>
    </main>
  );
}

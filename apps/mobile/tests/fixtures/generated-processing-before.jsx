// Generated isolated fixture from original/current Web source; never imported by production.
import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import { AppIcon } from "../../../../web/components/AppIcon";
import { ProcessingOrbit } from "../../../../web/components/ProcessingOrbit";
import { EpisodeShownotes } from "../../../../web/app/dashboard/episodes/[id]/episode-shownotes";
import { presentProcessingError } from "../../../../web/app/dashboard/episodes/[id]/episode-processing-errors";
export function EpisodeUnprocessedState({ title, description, descriptionHtml, plainText, duration, seek, transcriptReady, processingJob, starting = false, completing, text, onRequestProcess, onRetry }) {
    const processing = starting || Boolean(processingJob && ["PENDING", "RUNNING"].includes(processingJob.status));
    const failed = processingJob && ["FAILED", "STALE"].includes(processingJob.status);
    const progressJob = processingJob || {
        job_id: "starting",
        kind: "ASR_EPISODE_TRANSCRIPTION",
        status: "PENDING",
        stage: "queued",
        activity: "queued",
        progress: 0,
        progress_is_estimate: true,
    };
    return _jsxs("div", { className: "episode-unprocessed", children: [_jsx("section", { className: processing ? "episode-unprocessed-cta is-processing" : "episode-unprocessed-cta", "aria-label": text("处理状态", "Processing status"), children: processing ? _jsx(UnprocessedProgress, { job: progressJob, text: text }) : completing ? _jsxs(_Fragment, { children: [_jsx("p", { role: "status", children: text("AI 处理已完成，正在载入内容…", "AI processing is complete, loading the content…") }), _jsx("button", { type: "button", onClick: () => window.location.reload(), children: text("重新载入", "Reload") })] }) : _jsxs(_Fragment, { children: [_jsx(AppIcon, { className: "episode-unprocessed-icon", name: "circle-slash", size: 32 }), _jsx("p", { children: failed
                                ? presentProcessingError(processingJob.error_message, text)
                                : transcriptReady
                                    ? text("逐字稿已经完成；完成 AI 处理后会一次性解锁本集工作区。", "The transcript is ready. Finish AI processing to unlock the episode workspace together.")
                                    : text("这期节目还没有进行处理，你可以成为第一个处理它的人！🥳", "This episode hasn't been requested for processing yet, you can be the first one! 🥳") }), _jsxs("button", { type: "button", onClick: (event) => (failed ? onRetry : onRequestProcess)(event.currentTarget), children: [_jsx(AppIcon, { name: "bot", size: 16 }), failed && transcriptReady ? text("重试 AI 处理", "Retry AI processing") : failed ? text("重新处理", "Try Again") : text("AI 处理", "AI Process")] })] }) }), _jsx(EpisodeShownotes, { title: title, description: description, descriptionHtml: descriptionHtml, plainText: plainText, duration: duration, seek: seek, text: text })] });
}
function processingLabel(job, text) {
    const labels = {
        queued: text("等待已确认的处理任务", "Waiting for the confirmed processing task"),
        preparing_audio: text("正在准备音频", "Preparing audio"),
        downloading_audio: text("正在下载本集音频", "Downloading episode audio"),
        loading_model: text("正在准备转录", "Preparing transcription"),
        transcribing: text("正在转录音频", "Transcribing audio"),
        finalizing: text("正在整理逐字稿与时间点", "Finalizing transcript and timestamps"),
        cleaning_transcript: text("正在校订逐字稿", "Cleaning the transcript"),
        generating_knowledge: text("正在生成本集内容", "Generating episode content"),
        planning_content: text("正在梳理主题与章节", "Organizing topics and chapters"),
        drafting_content: text("正在提炼要点与生成导图", "Drafting takeaways and mind map"),
        editing_content: text("正在校订本集内容", "Reviewing episode content"),
        summarizing_content: text("正在生成最终总结", "Writing the final summary"),
        publishing_content: text("正在保存处理结果", "Saving the results"),
        completed: text("处理完成", "Processing complete"),
        failed: text("处理未完成", "Processing did not complete"),
    };
    return labels[job.activity || job.stage];
}
function UnprocessedProgress({ job, text }) {
    const label = processingLabel(job, text);
    const running = job.status === "RUNNING";
    const progress = Math.max(0, Math.min(99, job.progress));
    const progressText = job.progress_is_estimate
        ? text(`预计进度 ${progress}%`, `Estimated progress ${progress}%`)
        : `${progress}%`;
    const batchDetail = job.batch_index && job.batch_count
        ? text(`第 ${job.batch_index}/${job.batch_count} 批`, `Batch ${job.batch_index} of ${job.batch_count}`)
        : job.stage_detail || "";
    return _jsxs("div", { className: `episode-unprocessed-progress ${running ? "is-running" : "is-pending"}`, children: [_jsx(ProcessingOrbit, { className: "episode-ai-loading" }), _jsxs("div", { className: "episode-unprocessed-progress-copy", children: [_jsx("p", { role: "status", children: running
                            ? `${label}${batchDetail ? ` · ${batchDetail}` : ""}${text("。你可以离开此页，稍后再回来查看。", ". You can leave this page and check back later.")}`
                            : text("这期节目正在等待处理。你可以离开此页，稍后再回来查看。", "The episode is pending processing. You can leave this page and check back later.") }), running ? _jsxs(_Fragment, { children: [_jsx("p", { className: "episode-unprocessed-progress-value", children: progressText }), _jsx("div", { className: "episode-unprocessed-progress-track", role: "progressbar", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": progress, "aria-valuetext": progressText, children: _jsx("span", { style: { transform: `translateX(-${100 - progress}%)` } }) })] }) : null] })] });
}

import { isASRActive, type ASREpisodeState, type ASRFailure, type ASRStatus } from './asr-contract.ts';
import type { EpisodeProgressPresentation } from '../../../../web/app/dashboard/episodes/[id]/episode-processing-surface';

const statusLabels: Record<ASRStatus, string> = { PENDING: '等待开始', SUBMITTING: '正在提交转录',
  WAITING_REMOTE: '等待转录服务完成', COMPLETED: '转录完成', FAILED: '转录未完成', CANCELLED: '任务已停止' };
export const failureLabels: Record<ASRFailure, string> = {
  SUBMISSION_OUTCOME_UNKNOWN: '提交结果不确定。设备不会自动再次提交；重新识别可能重复计费，请先向供应商核对。',
  REMOTE_FAILED: '供应商未完成转录。已有逐字稿仍然保留。',
  INVALID_RESULT: '返回内容缺少有效逐字稿或时间信息，未替换已有内容。',
  PROVIDER_UNAVAILABLE: '服务配置或密钥不可用，请检查服务设置。',
  REQUEST_REJECTED: '供应商拒绝了本次请求，请检查服务配置。',
  STORAGE_FAILED: '无法保存转录结果，已有逐字稿仍然保留。',
  AUTHENTICATION_FAILED: '转录服务拒绝访问（401/403），请检查该服务的 API Key 和语音转录权限。',
  QUOTA_EXCEEDED: '转录服务额度不足，请检查该服务的余额或套餐。',
  RATE_LIMITED: '转录服务请求过于频繁或达到额度限制，请稍后重试并检查用量。',
  MEDIA_PREPARATION_FAILED: '无法提取可用的 YouTube 音频，尚未提交转录。请检查视频是否公开、网络是否可访问，或导入音频文件后重试。',
};

export type ASRPresentation = { message: string; actionLabel: string; action: 'asr' | 'manage'; progress?: EpisodeProgressPresentation };

/** Present durable task and published content separately; Native has no percentage signal.
 * Web shows no processing surface once the workspace is ready (published AI content + its transcript), so an idle
 * ready episode returns null; running and failed tasks stay visible because they need the user's attention. */
export function presentASRState(state: ASREpisodeState, knowledgeReady = false): ASRPresentation | null {
  const { task, transcript } = state;
  const actionLabel = transcript ? '重新识别' : '生成逐字稿';
  const detail = task ? `${statusLabels[task.status]} · ${task.providerName} · ${task.model}` : '';
  const failure = task?.errorCode ? failureLabels[task.errorCode] : '';
  if (task && isASRActive(task)) {
    const message = `${detail}。${failure || '你可以离开此页，稍后再回来查看。'}`;
    return { message, actionLabel, action: 'asr', progress: { running: task.status !== 'PENDING', label: statusLabels[task.status],
      message, progress: null, progressText: '' } };
  }
  // A historical completed task cannot resurrect deleted content or hide an older successful transcript.
  const failedOrCancelled = task && ['FAILED', 'CANCELLED'].includes(task.status);
  if (failedOrCancelled) return { actionLabel, action: 'asr', message: `${detail}。${failure}` };
  if (!transcript) return { actionLabel, action: 'asr', message: '尚未生成逐字稿' };
  if (knowledgeReady) return null;
  // The readable transcript already unlocks the tabs on the device; AI content is generated from content management.
  return { actionLabel: 'AI 处理', action: 'manage', message: '逐字稿已经完成，可继续阅读；完成 AI 处理后会解锁摘要、导图、关键词和高亮。' };
}

import type { KnowledgeState } from './knowledge-client.ts';

export const LOCAL_ENDPOINT_TIMEOUT_MESSAGE = '访问本地 API 超时。请确认手机与服务电脑处于可互访的网络、电脑未休眠；蜂窝或其他网络下需使用手机可访问的 API 地址。';

export function knowledgeFailure(state: KnowledgeState): string {
  const stage = state.failedStage?.startsWith('transcript.cleanup') ? '逐字稿审校'
    : state.failedStage?.startsWith('spine.plan') ? '内容规划'
    : state.failedStage?.startsWith('spine.draft') ? '七项内容生成'
    : state.failedStage?.startsWith('spine.edit') ? '内容校订'
    : state.failedStage?.startsWith('spine.final') ? '摘要与完整性校验' : 'AI 处理';
  const labels: Record<string, string> = {
    AUTHENTICATION_FAILED: '模型服务拒绝授权，请检查密钥和模型权限。',
    QUOTA_EXCEEDED: '模型服务额度不足。', RATE_LIMITED: '模型服务限流，请稍后重试。',
    REQUEST_REJECTED: '模型服务不接受当前请求，请检查 API 模式及模型名称。',
    PROVIDER_UNAVAILABLE: '模型服务暂时不可用，请稍后重试。',
    REQUEST_TIMEOUT: '等待模型完整回复超时，服务端可能仍在处理。',
    LOCAL_ENDPOINT_TIMEOUT: LOCAL_ENDPOINT_TIMEOUT_MESSAGE,
    CONNECTION_LOST: '接收模型回复时连接断开。',
    REQUEST_INTERRUPTED: '模型请求被系统或应用中断。',
    INCOMPLETE_OUTPUT: '模型返回的内容被截断，请重试。', EMPTY_OUTPUT: '模型返回了空内容，请重试。',
    INVALID_OUTPUT: '模型输出未通过来源或格式校验，请重试。',
    INVALID_SOURCE_SUPPORT: '内容引用的逐字稿索引或证据片段不合格，校订后仍未通过。',
    INVALID_HIGHLIGHT: '高亮内容未通过原文引用校验，校订后仍未通过。',
    INVALID_CHAPTER_STRUCTURE: '章节、提纲与导图结构未保持一致，校订后仍未通过。',
    INVALID_SUMMARY: '摘要或摘要来源索引不合格，校订后仍未通过。',
    CONTEXT_LIMIT: '内容超过当前模型或请求的处理上限。', CONFIGURATION_CHANGED: '处理过程中服务配置或源稿发生变化，请重新开始。',
  };
  return `${stage}未完成：${labels[state.errorCode ?? ''] ?? '请重试 AI 处理。'}逐字稿已保留。`;
}

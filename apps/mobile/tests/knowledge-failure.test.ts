import test from 'node:test';
import assert from 'node:assert/strict';
import { knowledgeFailure } from '../src/knowledge/knowledge-failure.ts';

test('knowledge failure identifies stage and safe reason, never echoes arbitrary native/provider text', () => {
  const state = { episodeID: 1, generation: 1, sourceAvailable: true, sourceKind: 'canonical_asr', status: 'FAILED' };
  assert.match(knowledgeFailure({ ...state, failedStage: 'spine.draft.correction', errorCode: 'INVALID_OUTPUT' }), /七项内容生成.*来源或格式校验/);
  assert.match(knowledgeFailure({ ...state, failedStage: 'transcript.cleanup.1', errorCode: 'AUTHENTICATION_FAILED' }), /逐字稿审校.*拒绝授权/);
  assert.match(knowledgeFailure({ ...state, failedStage: 'spine.final.correction', errorCode: 'INVALID_SOURCE_SUPPORT' }), /摘要与完整性校验.*证据片段不合格/);
  assert.match(knowledgeFailure({ ...state, failedStage: 'spine.edit.2.correction', errorCode: 'INVALID_HIGHLIGHT' }), /内容校订.*原文引用校验/);
  assert.doesNotMatch(knowledgeFailure({ ...state, failedStage: 'secret-value', errorCode: 'reflected-key' }), /secret-value|reflected-key/);
});

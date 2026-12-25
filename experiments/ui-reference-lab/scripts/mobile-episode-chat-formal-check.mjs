import assert from 'node:assert/strict';

// Exercise the production router, workspace and registered Capacitor history port.
// Only the native transport is synthetic; no provider or personal history is used.
export async function verifyFormalEpisodeChat(page, width, out) {
  const citation = { episode_id: 1, episode_title: '真实边界隔离测试单集', podcast_title: '测试播客',
    start_seconds: 42, text: '隔离测试逐字稿中的内容。', source_layer: 'raw' };
  const question = '测试本集引用';
  const result = { question, answer: '当前单集来源[1]。', mode: 'ai-grounded-retrieval', citations: [citation] };
  await page.evaluate(async ({ question, result }) => {
    const history = await window.Capacitor.nativePromise('LintinEpisodeChat', 'history', { episodeID: 1 });
    await window.Capacitor.nativePromise('LintinEpisodeChat', 'saveHistory', { episodeID: 1,
      revision: history.revision, messagesJSON: JSON.stringify([
        { id: 'fixture-user', role: 'user', content: question },
        { id: 'fixture-assistant', role: 'assistant', content: result.answer, result },
      ]) });
    location.hash = '#/dashboard/episodes';
  }, { question, result });
  await page.getByRole('link', { name: '真实边界隔离测试单集', exact: true }).click();
  await page.getByRole('button', { name: '打开本集问答', exact: true }).click();
  await page.locator('.episode-chat-message.is-assistant').getByText('当前单集来源', { exact: false }).waitFor();
  const before = await page.evaluate(() => window.asrTest.calls.filter(call => ['playEpisode', 'playerCommand'].includes(call.method)).length);
  await page.getByRole('button', { name: '来源 1，跳转到 0:42', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#transcript-sentence-21')?.closest('.transcript-turn')?.classList.contains('located'));
  assert.equal(await page.evaluate(() => window.asrTest.calls.filter(call => ['playEpisode', 'playerCommand'].includes(call.method)).length), before);
  if (width < 1024) {
    await page.locator('.episode-chat-panel').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '打开本集问答', exact: true }).click();
  } else assert.equal(await page.locator('.episode-layout').evaluate(node => node.classList.contains('is-split')), true);
  await page.getByRole('textbox', { name: '输入你的问题', exact: true }).fill('尚无模型时不能发送？');
  await page.getByRole('button', { name: '发送问题', exact: true }).click();
  await page.getByText('请先在「设置 › 开发者」中启用模型服务。', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.asrTest.calls.some(call => call.method === 'answer')), false);
  await page.getByRole('button', { name: '清空聊天记录', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '清空', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.episode-chat-message').length === 0);
  await page.screenshot({ path: new URL(width + '-formal-chat-cleared.png', out).pathname });
  await page.keyboard.press('Escape');
  await page.locator('.episode-chat-panel').waitFor({ state: 'detached' });
  const history = await page.evaluate(() => window.Capacitor.nativePromise('LintinEpisodeChat', 'history', { episodeID: 1 }));
  assert.deepEqual(JSON.parse(history.messagesJSON), []);
  return { history: true, citation: '42s current Reader without playback', modelMissing: 'zero answer calls', clear: true };
}

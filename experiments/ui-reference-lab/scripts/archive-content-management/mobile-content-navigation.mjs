// Archived 2026-09-30: content management was explicitly removed by the user.
export async function openContentManagement(page) {
  if (await page.locator('.settings-info-dialog[open]').count()) return;
  await page.locator('.episode-actions .more-button').click();
  await page.getByRole('menuitem', { name: '管理本集内容', exact: true }).click();
  await page.locator('.settings-info-dialog[open]').waitFor();
}
export async function closeContentManagement(page) {
  if (!await page.locator('.settings-info-dialog[open]').count()) return;
  await page.locator('.settings-info-dialog .settings-info-close').click();
  await page.locator('.settings-info-dialog').waitFor({ state: 'detached' });
}

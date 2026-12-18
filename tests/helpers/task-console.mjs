import assert from 'node:assert/strict';

// Exercise the public entry point even when a previous employee's dialog is still open.
export async function openMemberConsole(page, agentId) {
  const modal = page.locator('#console-panel:modal');
  if (await modal.isVisible()) await modal.locator('[data-close-task-console]').click();
  if (!await page.locator('#workspace-details').isVisible()) await page.locator('[data-toggle-task-details]').click();
  await page.locator(`[data-task-member-console="${agentId}"]`).click();
  await modal.waitFor();
  assert.equal(await page.locator('#run-workspace').getAttribute('data-agent-id'), agentId);
  await assertSingleConsole(page);
}

export async function assertSingleConsole(page) {
  const modal = page.locator('#console-panel:modal');
  await modal.locator('.console-heading strong').waitFor();
  assert.equal(await modal.locator('nav, [data-select-agent], [data-task-member-console]').count(), 0);
  assert.ok(await modal.evaluate(el => el.querySelector('.console-main').clientWidth === el.clientWidth && el.scrollWidth === el.clientWidth),
    'the log occupies the full dialog width without horizontal overflow');
}

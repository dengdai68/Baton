// Drive the scroll area itself and wait for the renderer to settle its cursor.
// Home also works for short pages whose contents have no vertical overflow.
export async function scrollEarlier(page, selector) {
  const stream = page.locator(selector);
  const cursor = await stream.getAttribute('data-history-before');
  if (!cursor) throw Error('Expected an earlier page for '+selector);
  const distance = await stream.evaluate(el => el.scrollTop);
  if (distance <= 2) await stream.press('Home');
  else {
    await stream.hover({position:{x:4,y:8}});
    // Lazy console bodies can expand while the wheel gesture travels up.
    await page.mouse.wheel(0, -Math.max(100000, Math.ceil(distance * 2)));
  }
  await page.waitForFunction(({selector,cursor}) => {
    const element = document.querySelector(selector);
    return element && element.dataset.historyBefore !== cursor;
  }, {selector,cursor});
}

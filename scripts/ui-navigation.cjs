// Navigate through the same visible entry points as the five-tab app.
async function clickEntry(page,selector) {
  if(['#chat-new-btn','#chat-config-btn','#relay-clear-chat'].includes(selector) && await page.locator(selector).first().isHidden())
    await page.locator('#chat-more-btn').click();
  if(selector.includes('[data-svc-')){
    const action=page.locator(selector).first();
    if(!await action.isVisible())await action.locator('xpath=ancestor::article').locator('.svc-more').click();
    return action.click();
  }
  let match=selector.match(/^\[data-home-relay=["']?(chat|config|probe)["']?\]$/);
  if(match){
    const sub=match[1];
    const openChat = async () => {
      const tab = page.locator('[data-pocket=chat]');
      if (await tab.count()) return tab.click();
      const homeCard = page.locator('#home-chat-mini');
      if (!await homeCard.isVisible()) await page.locator('[data-pocket=home]').click();
      return homeCard.click();
    };
    if(sub==='chat')return openChat();
    await openChat();
    await page.locator('#chat-more-btn').click();
    await page.locator('#chat-config-btn').click();
    if(sub==='probe')await page.locator('[data-rsub=probe]').click();
    return;
  }
  match=selector.match(/^\[data-tool=["']?(days|score|vault|qrflow|monitor)["']?\]$/);
  if(match){
    if(match[1]==='monitor')return page.locator('[data-pocket=monitor]').click();
    await page.locator('[data-pocket=tools]').click();
    return page.locator('#tool-content [data-q-tool='+match[1]+']').click();
  }
  if(['#tab-library','#tab-tasks','#select-button'].includes(selector) && !await page.locator(selector).isVisible()){
    await page.locator('[data-pocket=tools]').click();await page.locator('#tool-content [data-q-tool=gif]').click();
    return page.locator((selector==='#select-button'?'.chengkong-import ':'')+'[data-q-gif='+({'#tab-library':'library','#tab-tasks':'tasks','#select-button':'select'}[selector])+']').click();
  }
  if((selector==='#home-status' || selector.startsWith('.monitor-tile')) && !await page.locator(selector).first().isVisible())await page.locator('[data-pocket=home]').click();
  return page.locator(selector).first().click();
}
module.exports={clickEntry};

import {startHttpService} from '../tests/fixtures/http-service.mjs';
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
let cleanup,b;
const errors=[];
try{
const {request,credentials}=await startHttpService({after:f=>cleanup=f},async paths=>{
 const {mkdir,writeFile,symlink}=await import('node:fs/promises');
 const prefix=paths.controlRoot+'/demo',root=prefix+'/lib/node_modules/@openai/codex';
 await mkdir(root,{recursive:true});await mkdir(prefix+'/bin');
 const pkg=version=>JSON.stringify({version,name:'@openai/codex',bin:'codex'});
 await writeFile(root+'/package.json',pkg('1.0.0'));
 await writeFile(root+'/codex','#!/bin/sh\n[ "$1" = --version ] || exit 1\necho "codex-cli 1.0.0"',{mode:0o700});
 await symlink(root+'/codex',prefix+'/bin/codex');
 const pi=prefix+'/lib/node_modules/@earendil-works/pi-coding-agent';
 const piPkg=version=>JSON.stringify({version,name:'@earendil-works/pi-coding-agent',bin:'pi'});
 await mkdir(pi,{recursive:true});
 await writeFile(pi+'/package.json',piPkg('1.0.0'));
 await writeFile(pi+'/pi','#!/bin/sh\n[ "$1" = --version ] || exit 1\necho "pi 1.0.0"',{mode:0o700});
 await symlink(pi+'/pi',prefix+'/bin/pi');
 await writeFile(prefix+'/bin/npm',`#!/bin/sh
if [ "$1" = config ]; then echo 'https://fixture.invalid/'; exit 0; fi
if [ "$1" = view ]; then echo '"1.2.0"'; exit; fi
case "$*" in
  *pi-coding-agent*)
    sleep 4
    printf '%s\\n' '#!/bin/sh' '[ "$1" = --version ] || exit 1' 'echo "pi 1.2.0"' > "${pi}/pi"
    echo '${piPkg('1.2.0')}' > "${pi}/package.json"
    exit 0;;
esac
if [ ! -f "${root}/attempt" ]; then
  touch "${root}/attempt"
  echo 'private-fixture-error' >&2
  exit 1
fi
sleep 6
printf '%s\n' '#!/bin/sh' '[ "$1" = --version ] || exit 1' 'echo "codex-cli 1.2.0"' > "${root}/codex"
echo '${pkg('1.2.0')}' > "${root}/package.json"`,{mode:0o700});
},{fixtureBin:'demo/bin'});
const r=await request('/api/settings/runtime-profiles');const origin=new URL(r.url).origin;
assert.equal(r.status,200);assert.equal((await request('/api/health')).status,200);
b=await chromium.launch({channel:'chrome'});
const p=await b.newPage();p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(e.message));
await p.request.post(origin+'/api/auth/login',{data:credentials,headers:{Origin:origin}});
let checks=0;
p.on('request',r=>{if(r.url().endsWith('/runtime_codex/check-update')) checks++;});
await p.goto(origin+'/settings/runtime');
const row=p.locator('[data-runtime-profile="runtime_codex"]');
const open=row.locator('.runtime-config'),d=p.locator('.runtime-dialog');
await open.waitFor();
assert.equal(await p.locator('button.runtime-config').count(),9);
await row.getByText('立即更新',{exact:true}).waitFor();
const logos=p.locator('button.runtime-config img');
assert.equal(await logos.count(),9);
const sources=await logos.evaluateAll(images=>Promise.all(images.map(async img=>{
 await img.decode();
 return img.getAttribute('src');
})));
assert.equal(new Set(sources).size,9);
assert.ok(sources.every(src=>src.startsWith('/icons/runtime-')));
assert.doesNotMatch((await p.locator('button.runtime-config').allTextContents()).join(' '),/位员工/);
assert.equal(await p.locator('details.runtime-config').count(),0);
for(const theme of ['light','dark']){
 await p.goto(origin+'/settings/appearance');
 await p.locator(`[name="theme"][value="${theme}"]`).check();
 await p.goto(origin+'/settings/runtime');
 await open.press('Enter');await d.waitFor();
 await d.locator('header').getByText('1.0.0 · 可用',{exact:true}).waitFor();
 assert.equal(await d.locator('header img').getAttribute('src'),'/icons/runtime-codex.svg');
 assert.equal(await p.getByRole('dialog',{name:'Codex',exact:true}).count(),1);
 assert.equal(await p.locator('#runtime-title-runtime_codex').count(),1);
for(const width of [1320,760,520]){
 await p.setViewportSize({width,height:680});
 const layout=await d.evaluate(n=>{
   const model=n.querySelector('[name=model]').getBoundingClientRect();
   const effort=n.querySelector('[name=effort]').getBoundingClientRect();
   const buttons=Array.from(n.querySelectorAll('footer button,[data-env-add]'),b=>{
     const css=getComputedStyle(b);
     return [b.getBoundingClientRect().height,css.fontSize,css.alignItems,css.justifyContent];
   });
   return {buttons,stacked:effort.top>=model.bottom};
 });
 assert.equal(layout.stacked,width===520);
 for(const button of layout.buttons) assert.deepEqual(button,[32,'12px','center','center']);
 console.log(width,await d.evaluate(n=>[n.offsetWidth,n.scrollWidth,n.querySelector('.runtime-body').scrollWidth,n.querySelector('footer').getBoundingClientRect().bottom]));
 assert.ok(await d.evaluate(n=>n.scrollWidth<=n.offsetWidth&&n.querySelector('footer').getBoundingClientRect().bottom<=innerHeight));
}
 await d.locator('[data-close]').click();
 assert.ok(await row.evaluate(n=>n.querySelector('[data-runtime-maintain]').getBoundingClientRect().right<=n.querySelector('.runtime-expand-icon').getBoundingClientRect().left));
}
assert.equal(checks,1,'fresh checks survive re-entering the panel');
await p.route('**/runtime_codex/update-status',async route=>{
 const response=await route.fetch();
 await route.fulfill({response,json:{...await response.json(),checkedAt:Date.now()-3600001}});
},{times:1});
const recheck=p.waitForRequest(r=>r.url().endsWith('/runtime_codex/check-update'));
await p.reload();
await recheck;
await open.click();
assert.equal(await d.locator('.runtime-version button,progress,[data-upgrade],[data-check]').count(),0);
assert.equal(await d.getByLabel('模型',{exact:true}).count(),1);
const base='/api/settings/runtime-profiles/runtime_codex/';
async function start(action){
 const response=await request(base+action,{method:'POST',body:'{}'});
 assert.equal(response.status,200);
}
async function waitForState(phase){
 for(let i=0;i<100;i++){
   const result=await (await request(base+'update-status')).json();
   if(result.phase===phase)return result;
   await p.waitForTimeout(50);
 }
 assert.fail('Missing '+phase);
}
await waitForState('available');
await d.locator('[data-close]').click();
const maintain=row.locator('[data-runtime-maintain]');
await maintain.click();
assert.equal((await waitForState('update_failed')).reason,'install');
await row.getByText('更新失败',{exact:true}).waitFor();
assert.ok(!(await row.innerText()).includes('private-fixture-error'));
assert.equal(await row.locator('h4 [role=alert]').evaluate(n=>getComputedStyle(n).fontSize),'11px');
await p.locator('[data-settings-page="appearance"]').click();
await p.locator('[data-settings-page="runtime"]').click();
assert.equal(await row.locator('[data-row-result]').textContent(),'');
await maintain.click();await waitForState('available');
// A fresh list has no open dialog or previously observed upgrade.
await p.reload();
await open.getByText(/1\.0\.0/).waitFor();
await open.getByText(/1\.0\.0 → 1\.2\.0/).waitFor();
await start('upgrade');
const piRow=p.locator('[data-runtime-profile="runtime_pi"]');
await piRow.getByText('立即更新',{exact:true}).click();
await piRow.locator('.runtime-badge').waitFor();
await row.locator('.runtime-badge').waitFor();
assert.ok(await piRow.locator('.runtime-badge').isVisible(),'two simultaneous upgrades');
assert.equal(await open.locator('.runtime-target').innerText().then(text=>text.trim()),'→ 1.2.0');
const gap=await open.locator('.runtime-badge').evaluate(b=>{
 const a=b.previousElementSibling.getBoundingClientRect(),c=b.getBoundingClientRect();
 return [c.left-a.right,c.y+c.height/2-a.y-a.height/2];
});
assert.deepEqual(gap,[8,0]);
await open.click();
await d.getByText('正在更新…',{exact:true}).waitFor();
assert.equal(await d.locator('.runtime-version button,progress').count(),0);
assert.equal(await d.locator('.runtime-version').count(),0);
const updating=d.locator('header h2 + .runtime-updating');
for(const width of [1320,760,520]){
 await p.setViewportSize({width,height:740});
 const boxes=await updating.evaluate(el=>[el,el.previousElementSibling,...el.children].map(n=>{
   const b=n.getBoundingClientRect();
   return {center:b.top+b.height/2,height:b.height,left:b.left,right:b.right};
 }));
 assert.equal(boxes[0].height,24);
 assert.ok(boxes[0].left>boxes[1].right);
 for(const box of boxes)assert.equal(box.center,boxes[0].center);
}
assert.match(await updating.getAttribute('aria-description'),/新调用、配置保存和连接测试/);
assert.ok(await d.locator('[data-test-runtime]').isDisabled());
await d.locator('[data-close]').click();
await row.locator('.runtime-badge').waitFor();
await open.click();
await d.getByText('正在更新…',{exact:true}).waitFor();
assert.doesNotMatch(await d.innerText(),/模型列表加载失败/);
await d.locator('[data-close]').click();
await open.getByText(/1\.2\.0/).waitFor();
await piRow.locator('.runtime-badge').waitFor({state:'hidden'});
await piRow.locator('[data-runtime-summary]').filter({hasText:/^1\.2\.0/}).waitFor();
await row.locator('.runtime-badge').waitFor({state:'hidden'});
assert.equal(await open.locator('.runtime-target').count(),0);
await open.click();
await d.locator('header').getByText('1.2.0 · 可用',{exact:true}).waitFor();
assert.equal(await d.locator('.runtime-version,[data-phase]').count(),0);
assert.ok(await updating.isHidden());
assert.ok(await d.locator('[data-test-runtime]').isEnabled());
// Keep the pointer outside the picker while exercising keyboard dismissal.
await p.mouse.move(1,1);
const model=d.locator('[role=combobox]');
await model.fill('test-model');
assert.equal(await model.getAttribute('aria-expanded'),'true');
await model.press('Escape');
assert.equal(await model.getAttribute('aria-expanded'),'false');
assert.equal(await d.locator('.runtime-discard').count(),0);
await d.locator('[data-cancel-runtime]').click();await p.getByText('继续编辑').click();
assert.equal(await model.inputValue(),'test-model');
await p.route('**/runtime-profiles/runtime_codex',route=>route.fulfill({status:400,json:{error:'保存失败'}}),{times:1});
await model.press('Control+s');
await d.locator('[data-runtime-result][role=alert]').waitFor();
assert.equal(await model.inputValue(),'test-model');
await model.press('Control+s');await d.getByText(/^已保存。/).waitFor();
await d.locator('[data-close]').click();assert.ok(await open.evaluate(n=>document.activeElement===n));await open.click();
await d.locator('[data-env-add]').click();
await d.locator('[data-close]').click();
await p.getByText('放弃更改',{exact:true}).click();
await d.waitFor({state:'detached'});
await p.locator('[data-settings-page="appearance"]').click();
await open.waitFor({state:'hidden'});
let reads=0;
p.on('request',r=>{ if(r.url().endsWith(base+'update-status')) reads++; });
await p.waitForTimeout(3300);
assert.equal(reads,0,'Runtime polling must stop outside the panel');
const resumed=p.waitForRequest(r=>r.url().endsWith(base+'update-status'));
await p.locator('[data-settings-page="runtime"]').click();
await resumed;
await open.getByText(/1\.2\.0/).waitFor();
await piRow.locator('.runtime-badge').waitFor({state:'hidden'});
await piRow.locator('[data-runtime-summary]').filter({hasText:/^1\.2\.0/}).waitFor();
await row.locator('[role=switch]').click();
await open.getByText(/已停用/).waitFor();
assert.equal(await row.locator('[data-row-result]').textContent(),'');
const arrow=await row.locator('.runtime-expand-icon').boundingBox();
await p.mouse.click(arrow.x+arrow.width/2,arrow.y+arrow.height/2);
await d.locator('header').getByText('1.2.0 · 已停用',{exact:true}).waitFor();
assert.deepEqual(errors,[]);
console.log('PASS Runtime dialog, warning dismissal, retry, concurrent upgrades and draft handling');
}finally{await b?.close();await cleanup?.()}

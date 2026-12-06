import { html, insertHtml, setHtml } from "./html.mjs";
import {$t,$tm} from '../client/i18n.mjs';
import {attentionTitle,attentionTypes,reminderIntervals} from '../client/attention.mjs';

const base = '/api/settings/notifications';
/** Render operator-owned notification controls, using only public credential metadata. */
export async function mountNotificationSettings(panel,{api,readOnly}) {
  const view = document.createElement('div');
  view.textContent = $t("正在读取…");
  panel.replaceChildren(view);
  const write = (path,method,input) => api(path,{method,body:JSON.stringify(input)});
  const mobile = $t("手机推送"), mac = $t("Mac 系统通知");
  try {
    const [prefs,...local] = await Promise.all([api(base),...(readOnly ? [] : [
      api(base+'/credentials/apns'),api(base+'/credentials/fcm'),api('/api/settings/current-workspace')
    ])]);
    const toggle = (text,checked,attrs) => html`<label class="settings-toggle"><span>${text}</span><input type="checkbox" ${checked ? 'checked' : ''} ${attrs} ${readOnly ? 'disabled' : ''}></label>`;
    const events = attentionTypes.map(type => html`<div class="settings-row settings-row-wrap" role="group" aria-label="${attentionTitle(type)}">
      <strong class="settings-row-text">${attentionTitle(type)}</strong>
      ${toggle(mac,prefs.events[type].desktop,html`data-type="${type}" data-channel="desktop"`)}
      ${toggle(mobile,prefs.events[type].push,html`data-type="${type}" data-channel="push"`)}
      </div>`);
    const options = reminderIntervals.map(h => html`<option value="${h}" ${h === prefs.reminderHours ? 'selected' : ''}>
      ${h ? $t("{0} 小时",[h]) : $t("关闭")}</option>`);
    setHtml(view, html`<h3>${$t("通知")}</h3><div class="settings-group"><div class="settings-box">${events}
      <label class="settings-row settings-row-wrap"><strong class="settings-row-text">${$t("提醒间隔")}</strong>
        <select data-hours ${readOnly ? 'disabled' : ''}>${options}</select></label>
      <div class="settings-row">${toggle($t("推送显示名称"),prefs.showNames,'data-names')}</div></div></div>
      <p class="field-hint" role="status" aria-live="polite"></p>`);
    const status = view.querySelector('[role="status"]');
    view.onchange = async ({target:el}) => {
      if (readOnly || !el.matches('[data-type],[data-hours],[data-names]')) return;
      const {type,channel} = el.dataset;
      const patch = type ? {events:{[type]:{[channel]:el.checked}}} : el.hasAttribute('data-hours') ? {reminderHours:Number(el.value)} : {showNames:el.checked};
      el.disabled = true;
      try { Object.assign(prefs,await write(base,'PUT',patch)); status.textContent = $t("已保存"); }
      catch (error) {
        if (el.type === 'checkbox') el.checked = !el.checked; else el.value = prefs.reminderHours;
        status.textContent = error.message;
      } finally { el.disabled = false; }
    };
    if (readOnly) return;
    for (const [i,kind] of ['apns','fcm'].entries()) {
      const value = local[i], form = document.createElement('form');
      form.className = 'settings-group';
      setHtml(form, html`<h4>${kind === 'apns' ? 'APNs' : 'FCM'}</h4><div class="settings-box">
        <div class="settings-row settings-row-wrap"><span class="settings-row-text"><small>${value.configured
          ? [value.keyId,value.teamId,value.bundleId,value.project_id,value.client_email,value.fingerprint,new Date(value.updatedAt).toLocaleString()].filter(Boolean).join(' · ')
          : $t("未配置")}</small></span></div>
        ${kind === 'apns' ? ['keyId','teamId','bundleId'].map((name,i) => html`<label class="settings-row settings-row-wrap">
          <span class="settings-row-text">${['Key ID','Team ID','Bundle ID'][i]}</span>
          <input required name="${name}" value="${value[name] || (i === 2 ? 'com.dengdai68.baton.mobile' : '')}"></label>`) : ''}
        <label class="settings-row settings-row-wrap"><span class="settings-row-text">${kind === 'apns' ? $t("APNs 私钥") : $t("Firebase 服务账号")}</span>
          <input required type="file" name="key" accept="${kind === 'apns' ? '.p8' : '.json'}"></label>
        <div class="settings-row settings-row-wrap"><button class="small-button" type="submit">${$t("保存")}</button>
        ${value.configured ? html`<button class="small-button danger" type="button" data-remove>${$t("删除")}</button>` : ''}</div></div>`);
      view.append(form);
      // Read the selected file only when the operator submits the form.
      async function change(method) {
        const buttons = [...form.querySelectorAll('button')];
        buttons.forEach(b => {b.disabled=true;});
        try {
          let body;
          if (method === 'PUT') {
            const data = new FormData(form), file = data.get('key');
            if (!file || file.size > 32768) throw Error($t("推送凭据格式无效"));
            const content = await file.text();
            if (kind === 'apns') body = {keyId:data.get('keyId'),teamId:data.get('teamId'),bundleId:data.get('bundleId'),private_key:content};
            else {
              try { const {project_id,client_email,private_key} = JSON.parse(content); body={project_id,client_email,private_key}; }
              catch { throw Error($t("推送凭据格式无效")); }
            }
          }
          await write(base+'/credentials/'+kind,method,body);
          if (view.isConnected) await mountNotificationSettings(panel,{api,readOnly});
        } catch (error) { status.textContent = $tm(error.message); }
        finally { buttons.forEach(b => {b.disabled=false;}); }
      }
      form.onsubmit = e => {e.preventDefault(); void change('PUT');};
      const remove = form.querySelector('[data-remove]');
      if (remove) remove.onclick = () => void change('DELETE');
    }
    const devices = local[2].devices.filter(d => d.scope === 'mobile' || d.access === 'relay');
    const results = {sent:$t("发送成功"),failed:$t("发送失败"),rejected:$t("服务拒绝"),unconfigured:$t("未配置"),invalid:$t("令牌已失效")};
    insertHtml(view, 'beforeend', html`<div class="settings-group"><h4>${$t("设备推送状态")}</h4><div class="settings-box">
      ${devices.length ? devices.map(d => html`<div class="settings-row settings-row-wrap"><div class="settings-row-text"><strong>${d.label}</strong>
        <small>${d.push?.registered ? $t("已注册") : $t("未注册")} · ${results[d.push?.lastResult] || $t("尚未发送")}
        ${d.push?.lastSentAt ? new Date(d.push.lastSentAt).toLocaleString() : ''}</small></div>
        <button type="button" data-test="${d.id}" class="small-button" ${d.push?.registered ? '' : 'disabled'}>${$t("发送测试通知")}</button></div>`)
        : html`<div class="settings-row">${$t("尚无已连接的手机")}</div>`}
      </div><button type="button" class="ghost-button" data-refresh>${$t("刷新")}</button></div>`);
    view.querySelector('[data-refresh]').onclick = () => void mountNotificationSettings(panel,{api,readOnly});
    for (const button of view.querySelectorAll('[data-test]')) button.onclick = async () => {
      button.disabled = true;
      try { const {queued} = await write(base+'/test','POST',{deviceId:button.dataset.test}); status.textContent = $t("已排队设备数：{0}",[queued]); }
      catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    };
  } catch (error) { view.textContent = error.message; }
}

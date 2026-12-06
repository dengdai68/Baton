import {html, setHtml} from './html.mjs';
import {$t} from '../client/i18n.mjs';
import {attentionTypes} from '../client/attention.mjs';

const path = '/api/settings/notifications';

export async function mountNotificationSettings(panel,{api,readOnly}) {
  const view = document.createElement('div');
  view.textContent = $t("正在读取…");
  panel.replaceChildren(view);
  try {
    const preferences = await api(path);
    setHtml(view, html`<h3>${$t("通知")}</h3><div class="settings-group"><div class="settings-box">
      <label class="settings-row settings-toggle"><span class="settings-row-text"><strong>${$t("允许通知")}</strong>
        <small>${$t("接收员工消息和任务提醒。")}</small></span><input type="checkbox" role="switch"></label>
      ${!readOnly && globalThis.window?.batonDesktop?.openNotificationSettings ? html`<div class="settings-row"><span class="settings-row-text">${$t("系统通知权限")}</span>
        <button class="small-button" type="button">${$t("前往系统设置")}</button></div>` : ''}
      </div><p class="field-hint" role="status"></p></div>`);
    const toggle = view.querySelector('input');
    const status = view.querySelector('[role="status"]');
    function display(prefs) {
      const enabled = attentionTypes.filter(type => prefs.events[type].desktop).length;
      toggle.checked = enabled > 0;
      toggle.indeterminate = enabled > 0 && enabled < attentionTypes.length;
    }
    display(preferences);
    toggle.disabled = readOnly;
    toggle.onchange = async () => {
      const events = Object.fromEntries(attentionTypes.map(type => [type,{desktop:toggle.checked}]));
      toggle.disabled = true;
      try {
        Object.assign(preferences,await api(path,{method:'PUT',body:JSON.stringify({events})}));
        status.textContent = '';
      } catch (error) { status.textContent = error.message; }
      finally { display(preferences); toggle.disabled = false; }
    };
    const settings = view.querySelector('button');
    if (settings) settings.onclick = async () => {
      try { await window.batonDesktop.openNotificationSettings(); }
      catch (error) { status.textContent = error.message; }
    };
  } catch (error) { view.textContent = error.message; }
}

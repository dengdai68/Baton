import { skeleton, safeUrl, setHtml, html } from "./html.mjs";
import {mountNotificationSettings} from './notification-settings.mjs';
import { $t, $tm, LANGUAGE_PREFERENCES, LOCALE_NAMES } from "../client/i18n.mjs";
import {runtimeLabel,RUNTIME_EFFORT_LEVELS} from "../client/runtime-providers.mjs";
import { DIRECTORY_THEMES, NAVIGATION, normalizePreferences, THEMES } from "./preferences.mjs";
import { createFloatingList, closeFloatingLists } from './floating-list.mjs';

export const SETTINGS_PAGES = { notifications:$t("通知"),
  general: $t("常规"), appearance: $t("外观"), workspaces: $t("工作空间"), workspace: $t("工作目录"), cli: "CLI",
  runtime: $t("运行时"), devices: $t("手机连接"), updates: $t("更新"), logs: $t("运行日志") };

const settingsIcon = id => {
  const paths = {
    general: html`<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>`, appearance: html`<path d="M12 2v2"/><path d="M14.837 16.385a6 6 0 1 1-7.223-7.222c.624-.147.97.66.715 1.248a4 4 0 0 0 5.26 5.259c.589-.255 1.396.09 1.248.715"/><path d="M16 12a4 4 0 0 0-4-4"/><path d="m19 5-1.256 1.256"/><path d="M20 12h2"/>`,
    workspace: html`<path d="M3 7h7l2 2h9v11H3zM3 7V4h7l2 3"/>`,
      runtime: html`<path d="M12 20v2"/><path d="M12 2v2"/><path d="M17 20v2"/><path d="M17 2v2"/><path d="M2 12h2"/><path d="M2 17h2"/><path d="M2 7h2"/><path d="M20 12h2"/><path d="M20 17h2"/><path d="M20 7h2"/><path d="M7 20v2"/><path d="M7 2v2"/><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="8" y="8" width="8" height="8" rx="1"/>`,
    cli: html`<path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/>`,
    updates: html`<circle cx="12" cy="12" r="9.25"/><path d="M12 16.5v-9m-3.75 3.75L12 7.5l3.75 3.75"/>`, logs: html`<path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>`,
    notifications: html`<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>`,
    devices: html`<rect x="7" y="2.5" width="10" height="19" rx="2.2"/><path d="M11 18.5h2"/>`
  };
  return html`<svg class="settings-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[id ===
    'workspaces' ? 'workspace' : id] || paths.general}</svg>`;
};

// Mirrors the provider effort vocabularies observed from the real CLIs in
// server/runtime/model-catalog.mjs; tests assert both sides stay equal. The
// catalog endpoint refines per-model availability whenever it loads.
export {RUNTIME_EFFORT_LEVELS};

const effortLabel = value => String(value).replace(/^[a-z]/, char => char.toUpperCase());

// Effort select options for a provider/model pair. catalog is null until the
// real source loads (or after it failed); fallbacks are labelled honestly and
// never pretend per-model knowledge the platform does not have.
export function runtimeEffortOptions(provider, modelId, catalog) {
  const defaults = [{ value: "", label: $t("默认（CLI 决定）") }];
  const entry = modelId && catalog?.models ? catalog.models.find(item => item.id === modelId) : null;
  if(!modelId && ['cursor','gemini','opencode'].includes(provider))return {options:defaults,note:$t("选择模型后显示其原生思考档位。")};
  if (provider === "claude-code") {
    if (entry) {
      if (!entry.levels?.length) return { options: defaults, note: entry.note || $t("配置声明该模型不支持思考档位。") };
      return { options: [...defaults, ...entry.levels.map(id => ({ value: id, label: effortLabel(id) }))], note: entry.note || "" };
    }
    return { options: [...defaults, ...RUNTIME_EFFORT_LEVELS["claude-code"].map(id => ({ value: id, label: effortLabel(id) }))], note: modelId ? $t("模型不在列表中（手工输入）；档位按 Claude Code CLI 集合展示，实际支持以调用为准。") : $t("档位由 CLI 按模型实际支持解析，不支持时回退。") };
  }
  if (entry) {
    const levels = (entry.levels || []).map(level => ({ value: level.id, label: level.default ? $t("{0}（模型默认）", [effortLabel(level.id)]) : effortLabel(level.id) }));
    if (!levels.length) return { options: defaults, note: entry.note || $t("目录中该模型未声明可调整的思考档位。") };
    return { options: [...defaults, ...levels], note: entry.note || $t("档位来自 {0}；账号实际可用性以调用为准。", [catalog.source]) };
  }
  return { options: [...defaults, ...(RUNTIME_EFFORT_LEVELS[provider] || []).map(id => ({ value: id, label: effortLabel(id) }))], note: modelId ? $t("模型不在目录中（手工输入）；档位按此 Runtime 集合展示，逐模型支持以调用为准。") : $t("未选择模型；逐模型档位在选择模型后精确展示。") };
}

const defaultLabel = value => value ? `${$t("默认")} · ${value}` : $t("默认");

export function environmentFields(container, names = []) {
  const rows = container.querySelector('[data-environment-rows]');
  function add(name = '') {
    const row = document.createElement('div');
    row.className = 'runtime-env-row';
    setHtml(row, html`<input data-env-name aria-label="${$t("变量名")}" placeholder="NAME" value="${name}" spellcheck="false" autocomplete="off">
      <input data-env-value type="password" aria-label="${$t("变量值")}" placeholder="${name ? $t("已保存") : $t("变量值")}" autocomplete="new-password">
      <button type="button" class="small-button" aria-label="${$t("移除")}">−</button>`);
    const key = row.querySelector('[data-env-name]'), value = row.querySelector('[data-env-value]');
    if (name) key.readOnly = true;
    row.originalName = name;
    value.oninput = () => { value.dataset.edited = 'true'; };
    row.querySelector('button').onclick = () => { row.remove(); container.querySelector('[data-env-add]').focus(); container.dispatchEvent(new Event('input',{bubbles:true})); };
    rows.append(row);
    return key;
  }
  function reset(keys) { rows.replaceChildren(); keys.forEach(name => add(name)); }
  reset(names);
  container.querySelector('[data-env-add]').onclick = () => { add().focus(); container.dispatchEvent(new Event('input',{bubbles:true})); };
  return {
    reset,
    entries: () => Array.from(rows.children, row => {
      const name = row.querySelector('[data-env-name]').value.trim(), input = row.querySelector('[data-env-value]');
      return {name, ...(!row.originalName || input.dataset.edited ? {value:input.value} : {})};
    })
  };
}

export const environmentMarkup = () => html`<div class="form-field runtime-env-fields"><div class="runtime-field-heading"><span class="runtime-field-label">${$t("环境变量")}</span><button class="text-action" type="button" data-env-add>${$t("添加变量")}</button></div>
  <div class="runtime-env-table"><div class="runtime-env-head"><span>${$t("变量名")}</span><span>${$t("变量值")}</span></div><div data-environment-rows></div><p class="field-hint runtime-env-empty">${$t("尚未添加变量")}</p></div></div>`;

export function runtimeModelFields(profile, { employee = false, model = '' } = {}) {
  const modelListId = employee ? 'employee-model-options' : `runtime-models-${profile.id}`;
  const modelId = employee ? 'employee-model' : modelListId + '-input';
  const effortId = employee ? 'employee-effort' : modelListId + '-effort';
  const placeholder = employee ? defaultLabel(profile.model) : $t("选择或输入模型");
  return html`
    <div class="form-field runtime-model-field">
      <label for="${modelId}">${$t("模型")}</label>
      <div class="runtime-model-row">
        <div class="runtime-model-picker">
          <input id="${modelId}" ${employee ? '' : html`name="model"`} role="combobox"
            aria-autocomplete="list" aria-expanded="false" aria-controls="${modelListId}" value="${model}"
            placeholder="${placeholder}" autocomplete="off" spellcheck="false" />
          <button type="button" class="model-picker-toggle" aria-label="${$t("展开模型列表")}" aria-controls="${modelListId}"><svg
            viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
          <div id="${modelListId}" class="model-options" role="listbox" aria-label="${$t("模型列表")}" hidden></div>
        </div>
        <button type="button" class="model-refresh" data-refresh-models aria-label="${$t("刷新模型列表")}" title="${$t("刷新模型列表")}">↻</button>
      </div>
      <p class="field-hint" data-model-status>${$t("模型列表：尚未加载。")}</p>
    </div>
    <div class="form-field runtime-effort-field">
      <label for="${effortId}">${$t("思考等级")}</label>
      <select id="${effortId}" ${employee ? '' : html`name="effort"`}></select>
      <p class="field-hint" data-effort-status hidden></p>
    </div>`;
}

export function bindRuntimeModelFields(card, api, profile, {employee = false, effort = '', deferCatalog = false} = {}) {
  const modelInput = card.querySelector('[role=combobox]'), effortSelect = card.querySelector('.runtime-effort-field select');
  const modelListId = modelInput.getAttribute('aria-controls');
  const modelStatus = card.querySelector('[data-model-status]'), effortStatus = card.querySelector('[data-effort-status]');
  const modelOptions = card.querySelector('.model-options');
  let activeOption = -1;
  let modelFloating;
  function closeModels() { if(modelFloating)modelFloating.close();else modelOptions.hidden = true; modelInput.setAttribute('aria-expanded', 'false'); modelInput.removeAttribute('aria-activedescendant'); activeOption = -1; }
  function showModels(all = false) { syncModel(all); modelFloating ||= createFloatingList(card.querySelector('.runtime-model-picker'),modelOptions,{maxHeight:226,onClose:()=>{modelInput.setAttribute('aria-expanded','false');modelInput.removeAttribute('aria-activedescendant');activeOption=-1;}});modelFloating.open(); modelInput.setAttribute('aria-expanded', 'true'); }
  function chooseModel(id) { modelInput.value = id; closeModels(); modelInput.dispatchEvent(new Event('input', { bubbles: true })); closeModels(); modelInput.focus(); }
  card.querySelector('.model-picker-toggle').addEventListener('click', () => { if (modelOptions.hidden) { modelInput.focus(); showModels(true); } else closeModels(); });
  modelInput.addEventListener('click', () => showModels(true));
  modelInput.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !modelOptions.hidden) { event.preventDefault(); closeModels(); return; }
    if (event.key === 'Tab') { closeModels(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    if (event.key === 'Enter') { if (!modelOptions.hidden && activeOption >= 0) { event.preventDefault(); chooseModel(modelOptions.children[activeOption].dataset.value); } return; }
    event.preventDefault(); if (modelOptions.hidden) showModels();
    const options = [...modelOptions.querySelectorAll('[role="option"]')]; if (!options.length) return;
    activeOption = activeOption < 0 ? (event.key === 'ArrowDown' ? 0 : options.length - 1) : (activeOption + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    options.forEach((option, index) => option.setAttribute('aria-selected', String(index === activeOption)));
    modelInput.setAttribute('aria-activedescendant', options[activeOption].id); options[activeOption].scrollIntoView({ block: 'nearest' });
  });
  card.querySelector('.runtime-model-picker').addEventListener('mouseleave', closeModels);
  const catalog = { state: 'idle', data: null, error: '', request: 0 };
  const findModel = () => catalog.data?.models?.find(item => item.id === modelInput.value.trim()) || null;
  function syncModel(all = false) {
    if (!profile.installed) { modelStatus.hidden = false; modelStatus.textContent = $t("未安装或客户端找不到可执行文件；安装并配置 PATH 后重新打开客户端。"); return; }
    modelStatus.hidden = catalog.state !== 'failed';
    modelOptions.replaceChildren(); activeOption = -1; modelInput.removeAttribute('aria-activedescendant');
    const query = all ? "" : modelInput.value.trim().toLowerCase();
    if (catalog.state === 'ok') for (const item of catalog.data.models.filter(item => !query || `${item.id} ${item.label || ''}`.toLowerCase().includes(query))) {
      const option = document.createElement('div'); option.setAttribute('role', 'option'); option.setAttribute('aria-selected', 'false'); option.id = `${modelListId}-${modelOptions.children.length}`;
      option.dataset.value = item.id; option.classList.toggle('current', item.id === modelInput.value.trim()); option.textContent = item.id + (item.resolvedTo ? ` → ${item.resolvedTo}` : ''); option.title = option.textContent;
      option.addEventListener('mousedown', event => event.preventDefault()); option.addEventListener('click', () => chooseModel(item.id)); modelOptions.append(option);
    }
    if (!modelOptions.children.length) { const empty = document.createElement('p'); empty.textContent = catalog.state === 'loading' ? $t("正在加载…") : catalog.state === 'failed' ? $t("加载失败，可重试或手工输入") : $t("无匹配模型，可手工输入"); modelOptions.append(empty); }
    const model = modelInput.value.trim();
    if (catalog.state === 'loading') modelStatus.textContent = $t("模型列表：正在加载…");
    else if (catalog.state === 'failed') modelStatus.textContent = $t("模型列表加载失败：{0}；仍可手工输入模型名。", [$tm(catalog.error)]);
    else if (catalog.state === 'ok' && !catalog.data.models.length) modelStatus.textContent = $t("模型列表为空（来源：{0}）；可手工输入。", [catalog.data.source]);
    else if (catalog.state === 'ok') {
      const found = findModel();
      modelStatus.textContent = $t("模型列表（{0}）：{1} 个可选，输入即筛选；也可手工输入。", [catalog.data.source, catalog.data.models.length]) + (model ? found ? $t("当前值在列表中{0}。", [found.current ? $t("，为本机当前生效模型") : '']) : $t("当前值不在列表中（手工输入），可保存；实际可用性以连接测试与真实调用为准。") : $t("留空使用 CLI 默认模型。"));
    } else modelStatus.textContent = $t("模型列表：尚未加载。");
  }
  function syncEffort(previous = effortSelect.value) {
    let cleared = '';
    const { options, note } = runtimeEffortOptions(profile.provider, modelInput.value.trim() || (employee ? profile.model : ''), catalog.data);
    effortSelect.replaceChildren(...options.map(option => { const element = document.createElement('option'); element.value = option.value; element.textContent = !option.value && employee ? defaultLabel(profile.effort) : option.label; return element; }));
    if (previous && profile.provider === 'opencode' && !catalog.data && !options.some(option => option.value === previous)) {
      effortSelect.add(new Option(previous, previous));
      effortSelect.value = previous;
    } else if (previous && options.some(option => option.value === previous)) effortSelect.value = previous;
    else if (previous) { effortSelect.value = ''; cleared = $t("原思考等级不适用于当前模型，已清除；保存前请重新选择。"); }
    effortStatus.textContent = cleared || note;
    effortStatus.hidden = !effortStatus.textContent;
  }
  async function loadCatalog(refresh=false) {
    if (!profile.installed) { syncModel(); return; }
    // Sequence every request: a response that returns after the user
    // collapsed the section or refreshed is stale and must never
    // overwrite the newer list or touch the effort options.
    const request = ++catalog.request;
    catalog.state = 'loading'; catalog.error = ''; syncModel();
    const provider = profile.provider;
    try {
      const data = await api(`/api/settings/runtime-profiles/models?provider=${encodeURIComponent(provider)}${refresh?'&refresh=true':''}`);
      if (!modelInput.isConnected || request !== catalog.request) return;
      catalog.data = data; catalog.state = 'ok';
    } catch (error) {
      if (!modelInput.isConnected || request !== catalog.request) return;
      catalog.data = null; catalog.error = error.message; catalog.state = 'failed';
    }
    syncModel(); syncEffort();
  }

  card.querySelector('[data-refresh-models]').addEventListener('click', () => { loadCatalog(true); });
  modelInput.addEventListener('input', () => { showModels(); syncEffort(); });
  syncEffort(effort);
  if (!deferCatalog) void loadCatalog();
  return { modelInput, effortSelect, loadCatalog };
}

// Host IPC rejections carry Electron's invoke prefix; show only the translated reason.
async function copyBrowserText(value) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(value); return; } catch { /* Some browsers only permit a user-initiated selection copy. */ }
  }
  const previous = document.activeElement;
  const field = document.createElement("textarea");
  field.value = value;
  field.readOnly = true;
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.appendChild(field);
  try {
    field.select();
    if (!document.execCommand("copy")) throw new Error($t("浏览器拒绝了复制"));
  } finally {
    field.remove();
    previous?.focus?.({ preventScroll: true });
  }
}
const hostErrorText = error => $tm(String(error?.message || '').replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ''));

export function createAppUpdateReminder(desktop, openUpdates) {
  if (!desktop?.respondToAppUpdate) return;
  const card = document.createElement('section');
  const entry = document.createElement('button');
  entry.type = 'button';
  entry.className = 'nav-item app-update-entry';
  entry.onclick = openUpdates;
  setHtml(entry, settingsIcon('updates'));
  card.className = 'app-update-notice';
  card.hidden = true;
  setHtml(card, html`<div class="update-summary">
    <img src="/icons/application-ui.png" width="28" height="28" alt="">
    <div role="status"><strong></strong><small></small></div>
  </div>
  <p role="alert" hidden></p>
  <div class="update-actions">
    <button type="button" class="small-button" data-ignore>${$t("忽略")}</button>
    <button type="button" class="primary-button compact" data-apply></button>
  </div>`);
  const ignore = card.querySelector('[data-ignore]'), apply = card.querySelector('[data-apply]');
  const error = card.querySelector('p');
  let current, pending = false;
  function render(value) {
    current = value;
    entry.hidden = card.hidden = !value.showReminder;
    if (card.hidden) return;
    const native = value.installMode === 'native';
    card.querySelector('strong').textContent = value.installing ? $t("正在重启安装…")
      : $t("更新已就绪");
    card.querySelector('small').textContent = 'Baton ' + value.version;
    error.hidden = !value.failed;
    error.textContent = value.failed ? $tm(value.message) : '';
    apply.textContent = native ? $t("重启更新") : $t("查看更新");
    ignore.disabled = apply.disabled = pending || value.installing;
    entry.title = [$t("查看更新"), 'Baton ' + value.version].join(' · ');
    entry.setAttribute('aria-label', entry.title);
    if (!card.isConnected) document.querySelector('.sidebar .settings-entry').before(card, entry);
  }
  async function respond(action) {
    if (pending || card.hidden) return;
    if (action === 'restart' && current.installMode !== 'native') return openUpdates();
    pending = true;
    render(current);
    try { render(await desktop.respondToAppUpdate(action, current.version)); }
    catch (e) { render({ ...current, failed: true, message: hostErrorText(e) }); }
    finally { pending = false; render(current); }
  }
  ignore.onclick = () => respond('ignore');
  apply.onclick = () => respond('restart');
  desktop.onAppUpdate(render);
  void desktop.getAppUpdateState().then(value => { if (!current) render(value); }).catch(() => {});
}

export function createAppUpdateUI(panel, desktop) {
  const status = panel.querySelector('[data-app-update-status]'), version = panel.querySelector('[data-app-version]');
  const check = panel.querySelector('[data-app-update-check]'), download = panel.querySelector('[data-app-update-download]');
  const install = panel.querySelector('[data-app-update-install]'), progress = panel.querySelector('progress');
  const progressRow = panel.querySelector('[data-app-update-progress]'), percent = panel.querySelector('[data-app-update-percent]');
  const automatic = panel.querySelector('[data-app-update-automatic]');
  const note = panel.querySelector('[data-app-update-note]'), channel = panel.querySelector('[data-app-update-channel]');
  let disposed = false, observed;
  function accept(value) {
    if (disposed) return; observed = value;
    const latest = value.version ? ` · ${value.releaseChannel === 'beta' ? $t("最新测试版 {0}", [value.version]) : $t("最新正式版 {0}", [value.version])}` : '';
    version.textContent = $t("当前版本 {0}{1}", [value.currentVersion || '—', latest]);
    status.textContent = $tm(value.message) || $t("正在读取更新状态…");
    const busy = value.installing || ['checking','downloading'].includes(value.phase);
    check.disabled = busy; check.textContent = value.phase === 'checking' ? $t("正在检查…") : $t("检查更新");
    automatic.checked = value.automaticUpdates === true;
    automatic.disabled = busy || !desktop?.setAutomaticUpdates;
    channel.value = value.channel === 'beta' ? 'beta' : 'stable'; channel.disabled = busy || !desktop?.setAppUpdateChannel;
    download.hidden = !value.canDownload; download.disabled = busy;
    install.hidden = !value.canInstall; install.textContent = value.installMode === 'native' ? $t("重启并安装") : $t("打开安装包");
    progressRow.hidden = value.phase !== 'downloading'; progress.value = value.percent || 0;
    percent.textContent = `${Math.floor(value.percent || 0)}%`;
    note.hidden = value.phase === 'downloading';
    note.textContent = value.version && value.installMode === 'manual' ? $t("当前版本或发布包不满足原生自动安装条件；下载后手动安装。")
      : value.channel === 'beta' ? $t("接收正式版和测试版。") : $t("仅接收正式版。");
  }
  async function run(method, ...args) {
    if (disposed) return;
    check.disabled = download.disabled = install.disabled = automatic.disabled = channel.disabled = true;
    try { accept(await desktop[method](...args)); }
    catch (error) { if (!disposed) { if (observed) accept(observed); status.textContent = hostErrorText(error) || $t("更新操作失败，请重试"); } }
    finally { if (!disposed) install.disabled = false; }
  }
  const unsubscribe = desktop?.onAppUpdate?.(accept);
  check.onclick = () => run('checkAppUpdate'); download.onclick = () => run('downloadAppUpdate'); install.onclick = () => run('installAppUpdate');
  // A failed switch re-renders the last host state, which restores the saved channel.
  automatic.onchange = () => run('setAutomaticUpdates', automatic.checked);
  channel.onchange = () => run('setAppUpdateChannel', channel.value);
  return { async refresh() {
    if (disposed || panel.hidden) return;
    if (!desktop?.getAppUpdateState) { status.textContent = $t("请使用支持应用更新的客户端版本。"); check.disabled = true; return; }
    await run('getAppUpdateState');
  }, dispose() { disposed = true; unsubscribe?.(); } };
}

/** 本机服务: keep the local service running under the system (launchd) or with the app. */
export function createResidentServiceUI(panel, desktop) {
  const toggle = panel.querySelector('[data-resident-toggle]'), status = panel.querySelector('[data-resident-status]');
  if (!toggle || !status) return { refresh() {}, dispose() {} };
  let busy = false, disposed = false;
  const describe = (value) => value.resident
    ? (value.state === "ready" ? $t("由系统托管，正在运行（进程 {0}）", [value.pid]) : $t("由系统托管：{0}", [value.state]))
    : $t("随 Baton 运行，退出 Baton 时停止");
  async function refresh() {
    if (disposed || busy) return;
    if (!desktop?.getServiceStatus) { toggle.disabled = true; status.textContent = $t("客户端宿主接口不可用，请重新打开应用。"); return; }
    try {
      const value = await desktop.getServiceStatus();
      if (disposed) return;
      toggle.checked = Boolean(value.resident); toggle.disabled = false; status.textContent = describe(value);
    } catch (error) { if (!disposed) { toggle.disabled = true; status.textContent = $t("读取本机服务状态失败：{0}", [error.message]); } }
  }
  toggle.onchange = async () => {
    const next = toggle.checked;
    busy = true; toggle.disabled = true;
    status.textContent = next ? $t("正在交给系统托管…") : $t("正在改为随 Baton 运行…");
    try { const value = await desktop.setResidentService(next); if (!disposed) { toggle.checked = Boolean(value.resident); status.textContent = describe(value); } }
    catch (error) { if (!disposed) { toggle.checked = !next; status.textContent = error.message; } }
    finally { busy = false; if (!disposed) toggle.disabled = false; }
  };
  return { refresh, dispose() { disposed = true; } };
}

export function createClosePreferenceUI(panel, desktop) {
  const form = panel.querySelector('[data-close-form]');
  const options = [...form.querySelectorAll('[name="closeMode"]')];
  const selected = () => options.find(option => option.checked)?.value || "";
  const save = form.querySelector('[type="submit"]'), status = panel.querySelector('[data-close-status]');
  const retry = panel.querySelector('[data-close-retry]');
  let saved = null, ready = false, busy = false, disposed = false, request = 0;
  const dirty = () => ready && selected() !== (saved || "");
  const sync = () => { options.forEach(option => { option.disabled = !ready || busy; }); save.disabled = !dirty() || busy || !["quit", "tray"].includes(selected()); };
  function accept(value) {
    if (value?.platform !== "darwin" || ![null, "quit", "tray"].includes(value.closeMode)) throw new Error($t("客户端偏好不可用"));
    saved = value.closeMode; status.classList?.toggle("saved", Boolean(saved)); options.forEach(option => { option.checked = option.value === saved; }); ready = true;
  }
  async function refresh() {
    if (disposed || panel.hidden || busy || dirty()) return;
    if (!desktop) { form.hidden = true; status.textContent = $t("客户端宿主接口不可用，请重新打开应用。"); return; }
    const id = ++request; busy = true; sync(); retry.hidden = true;
    try {
      const value = await desktop.getPreferences();
      if (disposed || id !== request) return;
      accept(value); status.textContent = saved ? $t("✓ 已保存；后续关闭窗口按此设置执行。") : $t("尚未设置；首次关闭窗口时会询问，取消不会保存选择。");
    } catch {
      if (!disposed && id === request) { ready = false; status.classList?.remove("saved"); status.textContent = $t("读取客户端偏好失败，请重试。"); retry.hidden = false; }
    } finally { if (!disposed && id === request) { busy = false; sync(); } }
  }
  form.onchange = () => { sync(); if(dirty())return form.onsubmit({preventDefault(){}}); };
  save.hidden = true;
  form.onsubmit = async event => {
    event.preventDefault(); if (save.disabled) return;
    busy = true; sync(); status.classList?.remove("saved"); status.textContent = $t("正在保存…");
    try {
      const value = await desktop.setCloseMode(selected());
      if (disposed) return;
      accept(value); status.textContent = $t("✓ 已保存；后续关闭窗口按此设置执行。");
    } catch { if (!disposed) { options.forEach(option => { option.checked = option.value === saved; }); status.textContent = $t("保存失败，已恢复原设置；请重新选择。"); } }
    finally { if (!disposed) { busy = false; sync(); } }
  };
  retry.onclick = refresh;
  sync();
  return { refresh, dispose() { disposed = true; ++request; } };
}

/** Language selector: saving persists in the host and reloads the interface in that language. */
export function createLanguagePreferenceUI(panel, desktop, reload = () => globalThis.location?.reload()) {
  const form = panel.querySelector('[data-language-form]'), select = form.querySelector('[name="language"]');
  const status = panel.querySelector('[data-language-status]');
  let saved = null, busy = false, disposed = false;
  const sync = () => { select.disabled = busy || saved === null; };
  function refresh() {
    if (disposed || busy) return;
    if (!desktop?.setLanguage) { form.hidden = true; status.textContent = $t("客户端宿主接口不可用，请重新打开应用。"); return; }
    // The preload supplied the saved choice with this page; a change reloads the page.
    const value = desktop.locale;
    if (!value) { status.textContent = $t("读取客户端偏好失败，请重试。"); return; }
    saved = LANGUAGE_PREFERENCES.includes(value.language) ? value.language : "system"; select.value = saved; sync();
  }
  select.onchange = async () => {
    if (busy || select.value === saved) return;
    busy = true; sync(); status.textContent = $t("正在保存…");
    try { await desktop.setLanguage(select.value); if (!disposed) reload(); }
    catch { if (!disposed) { select.value = saved; status.textContent = $t("保存失败，已恢复原设置；请重新选择。"); busy = false; sync(); } }
  };
  sync();
  return { refresh, dispose() { disposed = true; } };
}

export function createCliInstallationUI(panel, desktop) {
  const button = panel.querySelector('[data-cli-install]'), retry = panel.querySelector('[data-cli-refresh]');
  const status = panel.querySelector('[data-cli-status]'), paths = panel.querySelector('[data-cli-paths]');
  let disposed = false, busy = false, available = false;
  function accept(value) {
    available = value.canInstall === true;
    const command = value.commandPath?.endsWith('/baton-bate') ? 'baton-bate' : 'baton';
    for (const item of panel.querySelectorAll('[data-cli-example]')) {
      item.textContent = item.textContent.replace(/\bbaton(?:-bate)?\b/g, command);
    }
    paths.textContent = [value.commandPath, ...(value.profilePaths || [])].filter(Boolean).join('\n');
    setHtml(status, html`${value.cancelled ? (value.installed ? $t("已取消重新安装；现有 CLI 保持不变。") : $t("已取消，未安装。")) : value.installed ? html`<span class="status-pill done">${$t("已安装")}</span> ${$t(
      "请新开终端运行 baton help；已有终端需重新打开。").replace("baton", command)}` : (value.message || $t("自动安装尚未完成，可重试安装；仅写入当前用户的命令与受管 PATH 配置块。"))}`);
    button.textContent = value.installed ? $t("重新安装 CLI") : $t("安装 CLI");
    button.hidden = !value.supported;
  }
  const sync = () => { button.disabled = busy || !available; retry.disabled = busy; };
  async function run(install = false) {
    if (disposed || busy || (!install && panel.hidden)) return;
    if (!desktop?.getCliInstallation || !desktop?.installCli) {
      button.hidden = true; retry.hidden = true;
      status.textContent = $t("客户端宿主接口不可用，请重新打开应用后安装 CLI。"); return;
    }
    busy = true; sync(); status.textContent = install ? $t("正在安装 CLI…") : $t("正在检查 CLI 安装…");
    try {
      const value = await (install ? desktop.installCli() : desktop.getCliInstallation());
      if (!disposed) accept(value);
    } catch {
      if (!disposed) { available = false; status.textContent = $t("CLI 安装检查或操作失败，请刷新后重试；不会使用 sudo 或覆盖其他命令。"); }
    } finally { if (!disposed) { busy = false; sync(); } }
  }
  button.onclick = () => { if (!button.disabled) return run(true); };
  retry.onclick = () => run(); sync();
  return { refresh: () => run(), dispose() { disposed = true; } };
}

const RELAY_REFRESH_MS = 15000, INVITATION_REFRESH_MS = 2000;

/** Relay connection line for Settings → 工作空间: a status-pill tone and its text. */
export function relayConnectionStatus(state) {
  if (state?.error && !state.origin) return { tone:"failed", label:$t("无法连接"), text:state.error };
  if (!state?.origin) return { tone: "", label: $t("未设置"), text: $t("请在 setting.json 中配置 env.BATON_RELAY_URL，或设置同名环境变量。") };
  if (state.registered) return { tone: "done", label: $t("已连接"), text: $t("手机可经 Relay 访问这台 Mac。") };
  if (state.error) return { tone: "failed", label: $t("无法连接"), text: $t("正在重连 Relay（{0}），请检查地址。", [state.error]) };
  return { tone: "running", label: $t("正在连接"), text: $t("正在连接 Relay…") };
}

/** Progress of the one-time invitation shown on the page, judged from the latest Relay state. */
export function invitationOutcome(invitation, state, now = Date.now()) {
  if (!invitation) return null;
  const route = new URL(invitation.link).searchParams.get("r");
  const device = (state?.devices || []).find((item) => item.invitation === route);
  if (device) return { status: "paired", device };
  if (now >= invitation.expires) return { status: "expired" };
  return { status: "waiting", remaining: invitation.expires - now };
}

/** "m:ss" for the invitation countdown; never negative. */
export const invitationCountdown = (milliseconds) => {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/**
 * Remote access inside Settings → 工作空间 (Mac session only): the Relay address and
 * its connection, the Mac access fingerprint, one-time phone invitations, the phones
 * paired through the Relay, and the LAN / SSH direct connection of the workspace service.
 */
export function createRemoteAccessUI(container, { api, notify, confirmDialog, onDirectAccessChanged = () => {} }) {
  setHtml(container, html`<div class="settings-group" aria-labelledby="remote-access-title"><h4 id="remote-access-title" class="settings-toggle"><label for="relay-enabled">${$t("远程访问")}</label><input id="relay-enabled" type="checkbox" role="switch" aria-controls="relay-details" disabled /></h4>
      <small data-relay-read-error role="status" hidden></small>
      <div id="relay-details" hidden>
      <p class="settings-description">${$t("手机不在同一网络时经 Relay 连接这台 Mac。Relay 只转发端到端加密的数据，不保存账号和业务内容。")}</p>
      <div class="settings-box">
        <div class="settings-row"><div class="settings-row-text"><strong>${$t("Relay 地址")}</strong><code data-relay-origin></code><small data-relay-status role="status"></small></div><span class="status-pill" data-relay-pill hidden></span></div>
        <div class="settings-row" data-relay-account hidden><div class="settings-row-text"><strong>${$t("签发账号")}</strong><small data-relay-account-name></small></div></div>
        <div class="settings-row"><div class="settings-row-text"><strong>${$t("Mac 接入指纹")}</strong><small>${$t("手机使用此指纹验证工作空间 Server。")}</small><code class="relay-pin" data-relay-pin>—</code></div><button class="small-button" type="button" data-copy-relay-pin disabled>${$t("复制")}</button></div>
        <div class="settings-row"><div class="settings-row-text"><strong>${$t("配对设备")}</strong><small>${$t("生成十分钟内有效的一次性二维码，在手机登录页点扫码图标。")}</small></div><button class="small-button" type="button" data-add-phone disabled>${$t("配对设备")}</button></div>
        <div class="phone-pairing" data-phone-pairing aria-live="polite" hidden></div>
      </div></div></div>
    <div class="settings-group"><h4>${$t("局域网与 SSH 转发")}</h4><div class="settings-box" data-direct-access><div class="settings-row"><div class="settings-row-text"><small>${$t(
      "正在读取…")}</small></div></div></div></div>`);
  const toggle = container.querySelector("#relay-enabled"), details = container.querySelector("#relay-details");
  const readError = container.querySelector("[data-relay-read-error]");
  const origin = container.querySelector("[data-relay-origin]");
  const status = container.querySelector("[data-relay-status]"), pill = container.querySelector("[data-relay-pill]");
  const pin = container.querySelector("[data-relay-pin]"), copyPin = container.querySelector("[data-copy-relay-pin]");
  const account = container.querySelector("[data-relay-account]"), accountName = container.querySelector("[data-relay-account-name]");
  const add = container.querySelector("[data-add-phone]"), pairing = container.querySelector("[data-phone-pairing]");
  const direct = container.querySelector("[data-direct-access]");
  // invitation: the live one-time invitation; result: its outcome, kept until dismissed.
  let state = null, invitation = null, result = null, timer = null, ticker = null, active = false, disposed = false, busy = false, request = 0;
  const relay = (path = "", method = "GET", data) => api("/api/account/relay" + path, { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  // Polling rewrites only what changed, so screen readers do not repeat the status.
  /** Keep the pairing controls mounted while a poll returns the same content. */
  const updateInvitation = (node, content) => { if (node.innerHTML !== String(content)) setHtml(node, content); };
  function renderState() {
    toggle.checked = state.enabled;
    toggle.disabled = busy;
    details.hidden = !state.enabled;
    if (!state.enabled) {
      invitation = result = null;
      clearInterval(ticker);
      ticker = null;
      pairing.replaceChildren();
      pairing.hidden = true;
      return;
    }
    const connection = relayConnectionStatus(state);
    if (status.textContent !== connection.text) status.textContent = connection.text;
    pill.className = `status-pill ${connection.tone}`.trim(); pill.textContent = connection.label; pill.hidden = false;
    origin.textContent = state.origin || "—";
    account.hidden = !state.account || !state.origin;
    accountName.textContent = state.account || "";
    pin.textContent = state.pin || "—";
    copyPin.disabled = !state.pin;
    add.disabled = busy || !state.registered || Boolean(invitation);
  }

  function renderInvitation() {
    const outcome = invitationOutcome(invitation, state);
    if (outcome && outcome.status !== "waiting") { if (outcome.status === "paired") onDirectAccessChanged(); result = outcome; invitation = null; clearInterval(ticker); ticker = null; schedule(); renderState(); }
    if (result) {
      pairing.hidden = false;
      // An unexpected phone can be removed right here ("not me"); an expired code can be regenerated.
      const extra = result.status === "paired"
        ? html`<button class="small-button danger" type="button" data-remove-device="${result.device.id}">${$t("不是我，移除")}</button>`
        : html`<button class="small-button" type="button" data-add-phone ${busy || !state?.registered ? "disabled" : ""}>${$t("重新生成")}</button>`;
      updateInvitation(pairing, html`<div class="phone-pairing-text"><strong>${result.status === "paired" ? $t("已添加 {0}",
        [result.device.label]) : $t("配对地址已过期")}</strong><small>${result.status === "paired" ? $t("可在「当前账号登录的设备」中查看。") : $t("请重新生成配对二维码。")}</small></div><div class="settings-row-controls">${
        extra}<button class="small-button" type="button" data-dismiss-invitation>${$t("完成")}</button></div>`);
      return;
    }
    if (!outcome) { pairing.hidden = true; pairing.replaceChildren(); return; }
    pairing.hidden = false;
    if (!pairing.querySelector("[data-invitation-countdown]")) {
      setHtml(pairing, html`<img class="phone-pairing-qr" alt="${$t("一次性配对二维码")}" width="180" height="180" />
        <div class="phone-pairing-text"><strong>${$t("用手机 Baton 扫码配对")}</strong><small>${$t("扫码后手机直接登录此账号。")}</small><small data-invitation-countdown></small>
          <div class="phone-pairing-link"><input readonly aria-label="${$t("一次性配对地址")}" data-invitation-link /><button class="small-button" type="button" data-copy-invitation>${$t("复制地址")}</button></div>
          <div class="phone-pairing-actions"><button class="small-button" type="button" data-add-phone ${busy || !state?.registered ? "disabled" : ""}>${$t("刷新二维码")}</button><button class="ghost-button" type="button" data-cancel-invitation>${$t("取消")}</button></div></div>`);
      pairing.querySelector("img").src = safeUrl(invitation.qr, { image: true });
      pairing.querySelector("[data-invitation-link]").value = invitation.link;
      // Tapping the address selects it, so it can be copied even if the clipboard button is blocked.
      pairing.querySelector("[data-invitation-link]").addEventListener("focus", (event) => event.target.select());
      pairing.querySelector("[data-invitation-link]").addEventListener("click", (event) => event.target.select());
    }
    pairing.querySelector("[data-invitation-countdown]").textContent = $t("{0} 后失效，仅可使用一次。", [invitationCountdown(outcome.remaining)]);
  }

  async function loadDirectAccess() {
    try {
      const value = await api("/api/phone/status");
      if (disposed) return;
      if (value.origin) {
        setHtml(direct, html`<div class="settings-row"><div class="settings-row-text"><strong>${$t("已启用")}</strong><small>${$t("同一网络或 SSH 转发可访问 {0}；手机用账号密码登录。",
          [value.origin])}</small></div></div>${value.pairingOrigin && value.pairingOrigin !== value.origin ? html`<div class="settings-row"><div class="settings-row-text"><strong>${$t(
          "公网入口")}</strong><small>${value.pairingOrigin}</small></div></div>` : ""}${value.error ? html`<div class="settings-row"><div class="settings-row-text"><strong>${$t(
          "无法连接")}</strong><small>${$tm(value.error)}</small></div></div>` : ""}`);
        return;
      }
      setHtml(direct, html`<form class="settings-row settings-row-wrap settings-row-stacked" data-direct-form novalidate><div class="settings-row-text"><strong><label for="direct-origin">${$t(
        "工作空间地址")}</label></strong><small>${$t("手机在同一网络时，请使用此处显示的完整地址连接这台 Mac。")}</small></div>
        <div class="settings-row-controls phone-enable-controls"><input id="direct-origin" name="origin" type="url" autocomplete="off" spellcheck="false" /><label class="phone-relay-option"><input
          type="checkbox" name="ssh" />${$t("使用已配置的 SSH 转发")}</label><button class="small-button" type="submit">${$t("启用")}</button></div></form>`);
      direct.querySelector("[data-direct-form]").elements.origin.value = value.suggested || "";
    } catch (error) {
      if (!disposed) setHtml(direct, html`<div class="settings-row"><div class="settings-row-text"><strong>${$t("读取失败")}</strong><small>${error.message}</small></div><button class="small-button"
        type="button" data-retry-direct>${$t("重试")}</button></div>`);
    }
  }

  async function refresh() {
    if (disposed || !active || busy) return;
    const current = ++request;
    try {
      const value = await relay();
      if (disposed || current !== request) return;
      readError.hidden = true;
      state = value; renderState(); renderInvitation();
    } catch (error) {
      if (!disposed && current === request) { readError.textContent = error.message; readError.hidden = false; }
    } finally { if (current === request) schedule(); }
  }
  // Fast while a phone may be scanning; slow otherwise. Hidden pages never poll.
  // hide() (leaving Workspaces) runs after the click that triggered it, so the timer
  // is re-checked when it fires instead of only when it is scheduled.
  function schedule(fast = false) {
    clearTimeout(timer);
    if (active && !disposed) timer = setTimeout(() => { if (active && !disposed && !document.hidden) void refresh(); else schedule(); }, fast || invitation ? INVITATION_REFRESH_MS : RELAY_REFRESH_MS);
  }
  async function run(action, fastRefresh = false) {
    if (busy) return;
    busy = true; ++request; clearTimeout(timer); if (state) renderState();
    try { await action(); }
    catch (error) { notify(error.message, true); }
    finally { busy = false; if (state && !disposed) renderState(); schedule(fastRefresh); }
  }
  toggle.addEventListener("change", () => {
    const enabled = toggle.checked;
    void run(async () => {
      state = await relay("", "PATCH", { enabled });
      readError.hidden = true;
    }, enabled);
  });
  const copy = (value, message) => copyBrowserText(value).then(() => notify(message))
    .catch(error => notify($t("复制失败：{0}，请长按地址手动复制。", [error.message]), true));
  function startTicker() { clearInterval(ticker); ticker = invitation ? setInterval(renderInvitation, 1000) : null; }

  container.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-copy-relay-pin") && state?.pin) void copy(state.pin, $t("Mac 接入指纹已复制。"));
    if (button.hasAttribute("data-copy-invitation") && invitation) void copy(invitation.link, $t("配对地址已复制。"));
    if (button.hasAttribute("data-retry-direct")) void loadDirectAccess();
    if (button.hasAttribute("data-dismiss-invitation") || button.hasAttribute("data-cancel-invitation")) {
      // Cancelling only hides it; the unused invitation still expires on its own.
      invitation = null; result = null; clearInterval(ticker); ticker = null; renderInvitation(); renderState(); schedule();
    }
    if (button.hasAttribute("data-add-phone")) void run(async () => {
      const created = await relay("/invites", "POST", {});
      invitation = created; result = null; pairing.replaceChildren();
      renderInvitation(); renderState(); schedule(); startTicker();
    });
    const removed = state?.devices?.find((device) => device.id === button.dataset.removeDevice);
    if (removed) void run(async () => {
      if (!await confirmDialog({ title: $t("移除手机"), message: $t("移除「{0}」后，这台手机需要重新扫码才能连接。", [removed.label]), confirmLabel: $t("移除"), danger: true })) return;
      state = await relay("/devices/" + encodeURIComponent(removed.id), "DELETE");
      if (result?.device?.id === removed.id) { result = null; renderInvitation(); }
      onDirectAccessChanged(); notify($t("已移除 {0}。", [removed.label]));
    });
  });
  container.addEventListener("submit", (event) => {
    const directForm = event.target.closest("[data-direct-form]");
    if (!directForm) return;
    event.preventDefault();
    void run(async () => {
      await api("/api/phone/enable", { method: "POST", body: JSON.stringify({ origin: directForm.elements.origin.value.trim(), relay: directForm.elements.ssh.checked }) });
      notify($t("局域网直连已启用。"));
      await loadDirectAccess(); onDirectAccessChanged();
    });
  });
  return {
    show() { if (active || disposed) return; active = true; startTicker(); void refresh(); void loadDirectAccess(); },
    hide() { active = false; ++request; clearTimeout(timer); clearInterval(ticker); ticker = null; },
    dispose() { disposed = true; this.hide(); },
  };
}

// Render storage only on request. Each destructive action has its own confirmation.
export function mountStoragePanel(panel, {api,confirmDialog,readOnly}) {
  const refresh = panel.querySelector('[data-storage-refresh]'), list = panel.querySelector('[data-storage-items]');
  const status = panel.querySelector('[role="status"]');
  const labels = {
    database:$t("业务数据库"), history:$t("历史索引库"), records:$t("执行记录总量"), runs:$t("任务记录"), communications:$t("沟通记录"),
    'hidden-artifacts':$t("已隐藏的非交付产物快照"), extensions:$t("插件与 MCP 安装副本"), logs:$t("运行日志"), browser:$t("桌面浏览器数据"),
    'desktop-diagnostics':$t("桌面日志与崩溃转储"), 'legacy-config':$t("旧版配置目录"), 'legacy-run-files':$t("旧版执行记录目录")
  };
  const impacts = {
    database:$t("整理业务数据库和历史索引库，释放空闲页。整理期间请等待完成。"),
    extensions:$t("移除旧安装副本。当前目录、员工、角色和可续接任务引用的版本将保留。"),
    'hidden-artifacts':$t("永久移除隐藏产物的快照内容。产物记录、可见交付和工作目录原文件将保留。")
  };
  let busy = false, days = 7;
  // Use binary units consistently for both measured and reclaimed bytes.
  function size(bytes) {
    const units = ['B','KiB','MiB','GiB','TiB'];
    const power = bytes > 0 ? Math.min(units.length-1, Math.floor(Math.log(bytes)/Math.log(1024))) : 0;
    return Number((bytes/1024**power).toFixed(1)) + ' ' + units[power];
  }
  // Reuse the settings rows, including a selectable, wrapping path for unknown folders.
  function render(items) {
    list.hidden = false;
    setHtml(list, html`${items.map(({id,name,path,bytes,reclaimableBytes}) => {
      const title = labels[id] || $t("未识别目录 · {0}",[name]);
      const action = !readOnly && (Object.hasOwn(impacts,id) || id === 'logs');
      const note = $t("占用 {0} · 可回收 {1}",[size(bytes),size(reclaimableBytes)]);
      const retention = id === 'logs' && action ? html`<label>${$t("保留天数")} <input data-storage-days required type="number" min="1" step="1" value="${days}"></label>` : '';
      const button = action ? html`<button type="button" class="small-button" data-clean="${id}" aria-label="${$t("清理{0}",[title])}">${$t("清理")}</button>` : '';
      return html`<div class="settings-row settings-row-wrap"><div class="settings-row-text"><strong>${title}</strong>
        ${path ? html`<small>${path}</small>` : ''}<small>${note}</small></div>${retention}${button}</div>`;
    })}`);
  }
  // Lock controls throughout confirmation, mutation and the resulting measurement.
  panel.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || busy) return;
    const target = button.dataset.clean;
    const input = panel.querySelector('[data-storage-days]');
    if (target === 'logs' && (!input.reportValidity() || !Number.isSafeInteger(input.valueAsNumber))) { input.focus(); return; }
    if (input?.validity.valid && Number.isSafeInteger(input.valueAsNumber)) days = input.valueAsNumber;
    busy = true;
    let receipt = '';
    try {
      if (target) {
        const message = target === 'logs' ? $t("删除早于 {0} 天的历史日志，保留当前分卷。",[days]) : impacts[target];
        if (!await confirmDialog({title:$t("清理{0}",[labels[target]]),message,confirmLabel:$t("清理"),danger:true})) return;
      }
      panel.setAttribute('aria-busy','true');
      panel.querySelectorAll('input,button').forEach(control => { control.disabled = true; });
      if (target) {
        status.textContent = $t("正在清理…");
        const body = target === 'logs' ? {target,olderThanDays:days} : {target};
        const {freedBytes} = await api('/api/settings/storage/clean',{method:'POST',body:JSON.stringify(body)});
        receipt = $t("已释放 {0}",[size(freedBytes)]);
      }
      status.textContent = [receipt,$t("正在统计存储用量…")].filter(Boolean).join(' · ');
      const usage = await api('/api/settings/storage');
      render(usage.items);
      status.textContent = receipt || $t("统计时间 {0}",[new Date(usage.computedAt).toLocaleTimeString()]);
    } catch (error) { status.textContent = [receipt,$tm(error.message)].filter(Boolean).join(' · '); }
    finally {
      busy = false;
      panel.removeAttribute('aria-busy');
      panel.querySelectorAll('input,button').forEach(control => { control.disabled = false; });
      if (panel.isConnected && (panel.contains(document.activeElement) || document.activeElement === document.body)) {
        (target ? panel.querySelector(`[data-clean="${target}"]`) : refresh)?.focus();
      }
    }
  });
}

export function createSettingsUI({ api, notify, navigate, getSearchShortcuts, setSearchShortcuts, getPreferences, updatePreferences, clearInvalid, setInvalid, onWorkspaceSaved = () => {}, openModal, closeModal, confirmDialog, onDataReset, onResetStarted = () => {}, onResetFailed = () => {} }) {
  let workspaceLocation = null;
  let root = null, workspaceLoaded = false, runtimeLoaded = false;
  let deviceRefreshTimer = null;
  const runtimeRefreshers = new Set();
  const runtimeVisible = () => currentPage === "runtime" && !document.hidden;
  function syncRuntimePolling(entering = false) {
    for (const refresh of runtimeRefreshers) refresh(entering === true);
  }
  let logRequest = 0, currentPage = null;
  let closePreferenceUI = null, languagePreferenceUI = null, residentServiceUI = null, cliInstallationUI = null, appUpdateUI = null, remoteAccessUI = null;
  const refreshHostSettings = () => {
    if (currentPage === "workspaces") void residentServiceUI?.refresh();
    if (currentPage === "general") { void closePreferenceUI?.refresh(); void languagePreferenceUI?.refresh(); }
    if (currentPage === "cli") void cliInstallationUI?.refresh();
    if (currentPage === "updates") void appUpdateUI?.refresh();
  };
  function confirmDataReset() {
    openModal(html`<h2>${$t("清除所有数据")}</h2><p class="modal-intro">${$t("永久删除业务数据库与整个当前工作目录")} <code>${workspaceLocation || $t("请先确认工作目录")}</code>${$t(
      "，包括任务与沟通记录、数字员工、角色、团队、工作流、自动化、执行记录和该目录中的所有文件。")}</p><p class="settings-note">${$t("配置目录保留：登录认证、界面偏好、Runtime、插件、MCP、Git 凭据及日志不受影响。请先停止正在执行的任务和沟通。此操作无法撤销。")}</p><form id="reset-data-form"><div
      class="form-field"><label for="reset-current-password">${$t("当前密码")}</label><input id="reset-current-password" name="password" type="password" autocomplete="current-password"
      required /></div><div class="form-field"><label for="reset-confirmation">${$t("输入「清除所有数据」确认")}</label><input id="reset-confirmation" name="confirmation" autocomplete="off" required /></div><p
      data-reset-error role="alert"></p><div class="form-actions"><button class="ghost-button" type="button" data-cancel-reset>${$t("取消")}</button><button class="danger-button" type="submit"
      disabled>${$t("清除工作目录")}</button></div></form>`);
    const form = document.querySelector("#reset-data-form"), button = form.querySelector('[type="submit"]');
    form.oninput = () => { button.disabled = !form.elements.password.value || form.elements.confirmation.value !== $t("清除所有数据"); };
    form.querySelector('[data-cancel-reset]').onclick = closeModal;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      form.querySelector('[data-cancel-reset]').disabled = true;
      onResetStarted();
      form.querySelector('[data-reset-error]').textContent = $t("正在清除，请保持窗口打开…");
      try {
        const result = await api("/api/settings/reset", { method: "POST", body: JSON.stringify({ password: form.elements.password.value, confirmation: "清除所有数据" }) });
        onDataReset(result.next);
      } catch (error) {
        onResetFailed();
        form.querySelector('[data-cancel-reset]').disabled = false;
        form.elements.password.value = "";
        form.querySelector('[data-reset-error]').textContent = error.message;
        form.oninput();
      }
    };
  }

  async function loadLogs() {
    const panel = root?.querySelector('[data-settings-panel="logs"]');
    if (!panel || panel.hidden) return;
    const request = ++logRequest;
    const status = panel.querySelector('[data-log-status]');
    try {
      const result = await api("/api/settings/log-files");
      if (request !== logRequest || !panel.isConnected || panel.hidden) return;
      panel.querySelector('[data-log-directory]').textContent = result.directory;
      panel.querySelector('[data-log-file]').textContent = result.filePath;
      status.textContent = result.available ? $t("日志写入正常") : $t("日志不可写：{0} {1}", [result.error?.code || "", $tm(result.error?.message || "")]);
    } catch (error) {
      if (request === logRequest && panel.isConnected) status.textContent = $t("读取路径失败：{0}", [error.message]);
    }
  }

  async function loadRuntimes() {
    const container = root.querySelector('[data-runtime-config]');
    runtimeLoaded = true;
    setHtml(container, html`<p role="status">${$t("正在读取 Runtime 配置…")}</p>`);
    try {
      const { profiles } = await api('/api/settings/runtime-profiles');
      if (!container.isConnected) return;
      closeFloatingLists(container); container.replaceChildren();
      for (const profile of profiles) {
        const label = runtimeLabel(profile.provider);
        const row = document.createElement('div'); row.className = 'runtime-provider-row'; row.dataset.runtimeProfile = profile.id;
        const availabilityLabel = () => profile.installed ? (profile.enabled ? $t("可用") : $t("已停用")) : $t("未安装");
        const icon = html`<span class="settings-provider-icon" aria-hidden="true"><img width="22" height="22" alt="" src="${safeUrl(`/icons/runtime-${encodeURIComponent(profile.provider)}.svg`)}"></span>`;
        const updatingLabel = html`<i aria-hidden="true"></i><span>${$t("正在更新…")}</span>`;
        setHtml(row, html`<button type="button" class="runtime-config" aria-haspopup="dialog" aria-label="${$t("{0} 设置", [label])}">${icon}
          <div><h4 aria-label="${label}"><span>${label}</span><span class="runtime-badge runtime-updating" role="status" hidden>${updatingLabel}</span><span data-row-result role="alert"></span></h4><p class="field-hint" data-runtime-summary></p></div></button><div
          class="runtime-provider-actions"><button type="button" class="small-button" data-runtime-maintain hidden></button><span class="runtime-expand-icon" aria-hidden="true">›</span><label class="runtime-availability"><input type="checkbox" role="switch" aria-label="${$t("{0} 可用",
          [label])}" ${profile.enabled ? 'checked' : ''} ${profile.installed ? '' : 'disabled'} /><span class="visually-hidden" data-enabled-label>${availabilityLabel()}</span></label></div>`);
        container.append(row);
        const summary = row.querySelector('[data-runtime-summary]');
        let snapshot = {phase:'idle'}, refreshDialog, pending = false, timer;
        const endpoint = '/api/settings/runtime-profiles/'+encodeURIComponent(profile.id);
        const badge = row.querySelector('.runtime-badge');
        const maintain = row.querySelector('[data-runtime-maintain]');
        const rowResult = row.querySelector('[data-row-result]');
        const start = action => api(endpoint+'/'+action,{method:'POST',body:'{}'});
        function warn(message) {
          if (row.isConnected && runtimeVisible()) rowResult.textContent = message;
        }
        function display(next, entering = false) {
          if (snapshot.phase === next.phase && snapshot.current === next.current && snapshot.latest === next.latest) return;
          snapshot = next;
          badge.hidden = next.phase !== 'updating';
          const failed = next.phase === 'update_failed' || next.phase === 'check_failed';
          maintain.hidden = !profile.installed || (!next.canUpdate && !failed);
          maintain.textContent = next.canUpdate ? $t("立即更新") : $t("检查更新");
          maintain.title = next.canUpdate ? $t("更新到 {0}",[next.latest]) : $t("检查更新");
          rowResult.textContent = '';
          if (failed && !entering) warn(next.phase === 'update_failed' ? $t("更新失败") : $t("无法检查更新"));
          syncSummary();
        }
        maintain.onclick = async () => {
          rowResult.textContent = '';
          maintain.disabled = true;
          try { display(await start(snapshot.canUpdate ? 'upgrade' : 'check-update')); }
          catch (error) { warn($tm(error.message)); }
          finally { maintain.disabled = false; void refresh(); }
        };
        async function refresh(entering = false) {
          clearTimeout(timer);
          if (!runtimeVisible()) { rowResult.textContent = ''; return; }
          if (pending || !row.isConnected) return;
          pending = true;
          try {
            const next = await api(endpoint+'/update-status');
            if (!row.isConnected) return;
            if (!runtimeVisible()) return;
            display(next, entering);
            if (entering && profile.installed && !['updating','checking'].includes(next.phase) &&
                (!next.checkedAt || Date.now()-next.checkedAt >= 3600000)) {
              display(await start('check-update'));
            }
          } catch {
            // Preserve the last known state while the service reconnects.
          } finally {
            pending = false;
            if (row.isConnected) refreshDialog?.();
            // CLI and HTTP upgrades can start without opening the settings dialog.
            if (row.isConnected && runtimeVisible() && (profile.installed || refreshDialog || snapshot.phase==='updating'))
              timer = setTimeout(refresh, snapshot.phase==='updating' ? 800 : refreshDialog ? 2000 : 3000);
          }
        }
        const syncSummary = () => {
          const {current,latest,phase} = snapshot;
          const showTarget = current && latest && current !== latest && (phase === 'available' || phase === 'updating');
          const target = showTarget ? html`<span class="runtime-target"> → ${latest}</span>` : '';
          setHtml(summary, html`${current || ''}${target}${current ? ' · ' : ''}${availabilityLabel()} · ${profile.model || $t("CLI 默认模型")} · ${profile.effort ? effortLabel(profile.effort) : $t("默认思考等级")}`);
        };
        syncSummary();
        if (profile.installed) runtimeRefreshers.add(refresh);
        void refresh(true);
        const toggle = row.querySelector('[role="switch"]');
        const syncAvailability = () => {
          toggle.checked = profile.enabled; toggle.disabled = !profile.installed;
          row.querySelector('[data-enabled-label]').textContent = availabilityLabel(); syncSummary();
          const test = row.querySelector('[data-test-runtime]');
          if (test) test.disabled = !profile.enabled || test.form.dataset.busy === 'true';
        };
        toggle.onchange = async () => {
          rowResult.textContent = '';
          toggle.disabled = true;
          try {
            Object.assign(profile, await api(`/api/settings/runtime-profiles/${encodeURIComponent(profile.id)}`, { method: 'PUT', body: JSON.stringify({ enabled: toggle.checked }) }));
            syncAvailability();
            if (profile.enabled) void refresh();
          } catch (error) {
            const current = await api('/api/settings/runtime-profiles').catch(() => null);
            Object.assign(profile, current?.profiles.find(item => item.id === profile.id));
            syncAvailability(); warn($tm(error.message));
          }
          finally { toggle.disabled = !profile.installed; }
        };
        const opener = row.querySelector('.runtime-config');
        opener.onclick = () => {
          rowResult.textContent = '';
          const card = document.createElement('dialog');
          card.className = 'runtime-dialog';
          const titleId = 'runtime-title-'+profile.id;
          card.setAttribute('aria-labelledby',titleId);
          setHtml(card,html`<form class="runtime-profile-form">
            <header>${icon}
              <div><div class="runtime-title-line"><h2 id="${titleId}">${label}</h2>
                <span class="runtime-updating" role="status" hidden>${updatingLabel}</span>
              </div><small data-version></small></div>
              <button type="button" class="ghost-button" data-close aria-label="${$t("关闭")}">×</button></header>
            <div class="runtime-body">
              <h3>${$t("运行配置")}</h3>
              <div class="form-grid">${runtimeModelFields(profile,{model:profile.model})}${environmentMarkup()}</div>
              <p class="runtime-env-note">${$t("已保存的值不会回显；留空且未编辑表示保留原值。")}</p>
            </div>
            <footer class="form-actions"><button type="button" class="small-button" data-test-runtime>${$t("测试连接")}</button>
              <span role="status" data-runtime-result></span>
              <button type="button" class="ghost-button" data-cancel-runtime>${$t("取消")}</button>
              <button class="primary-button compact" type="submit">${$t("保存配置")}</button></footer></form>`);
          row.append(card);
          const find = selector=>card.querySelector(selector);
          const form = find('form'), status = find('[data-runtime-result]'), test = find('[data-test-runtime]');
          const save = find('[type=submit]'), version = find('[data-version]');
          const restrictions = $t("关闭弹窗后会继续更新。更新期间，此 Runtime 暂不接受新调用、配置保存和连接测试。");
          const updateStatus = find('.runtime-updating');
          updateStatus.title = restrictions;
          updateStatus.setAttribute('aria-description',restrictions);
          let dirty=false, saving=false;
          const close = () => {
            closeFloatingLists(card);
            refreshDialog = null;
            card.close(); card.remove(); opener.focus();
          };
          function cancel() {
            if (saving) return;
            if (!dirty) return close();
            const confirm = document.createElement('dialog');
            confirm.className='runtime-discard';
            confirm.setAttribute('aria-labelledby','discard-title');
            setHtml(confirm,html`<h3 id="discard-title">${$t("放弃未保存的更改？")}</h3>
              <p>${$t("尚未保存的模型、思考等级或环境变量更改将丢失。")}</p>
              <div class="form-actions"><button type="button" class="small-button danger">${$t("放弃更改")}</button>
              <button type="button" class="primary-button compact" autofocus>${$t("继续编辑")}</button></div>`);
            card.append(confirm);
            confirm.onclose=()=>{confirm.remove();if(confirm.returnValue==='discard')close();};
            confirm.querySelector('.danger').onclick=()=>confirm.close('discard');
            confirm.querySelector('.primary-button').onclick=()=>confirm.close();
            confirm.showModal();
          }
          card.oncancel=event=>{event.preventDefault();cancel();};
          find('[data-close]').onclick=find('[data-cancel-runtime]').onclick=cancel;
          const {loadCatalog} = bindRuntimeModelFields(card, api, profile, {effort: profile.effort, deferCatalog:true});
          const env = environmentFields(form, profile.environmentKeys);
          function render() {
            const updating=snapshot.phase==='updating';
            version.textContent = [profile.installed && snapshot.current, availabilityLabel()].filter(Boolean).join(' · ');
            updateStatus.hidden = !updating;
            save.disabled=saving || !dirty || updating;
            find('[data-refresh-models]').disabled=updating || saving;
            test.disabled=saving || !profile.enabled || updating;
          }
          // Model discovery invokes the CLI, which is unavailable during installation.
          let rendered=snapshot, catalogPending=true;
          refreshDialog=()=>{
            if (rendered!==snapshot) { rendered=snapshot; render(); }
            if (snapshot.phase==='updating') catalogPending=true;
            else if (catalogPending) { catalogPending=false; void loadCatalog(); }
          };
          render();
          card.showModal();
          find('[role=combobox]').focus();
          void refresh();
          form.addEventListener('input', () => { dirty=true; status.setAttribute('role','status'); status.textContent=$t("尚未保存；请保存后测试。"); render(); });
          form.onkeydown=event=>{
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase()==='s') {
              event.preventDefault(); if(!save.disabled) form.requestSubmit();
            }
          };
          const busy = value => {
            saving=value;
            if (value) status.setAttribute('role','status');
            form.querySelector('.runtime-body').inert=value;
            find('[data-close]').disabled=find('[data-cancel-runtime]').disabled=value;
            render();
          };
          form.addEventListener('submit', async event => {
            event.preventDefault();
            if (save.disabled) return;
            busy(true);
            const input = Object.fromEntries(['model','effort'].map(key => [key, form.elements[key].value.trim()]));
            try {
              input.environment = env.entries();
              const saved = await api(`/api/settings/runtime-profiles/${encodeURIComponent(profile.id)}`, { method: 'PUT', body: JSON.stringify(input) });
              if (!form.isConnected) return;
              Object.assign(profile, saved); env.reset(saved.environmentKeys || []); syncSummary(); syncAvailability();
              dirty = false; status.textContent = profile.enabled ? $t("已保存。可测试此配置。") : $t("已保存。启用后可测试。");
            } catch (error) { if (form.isConnected) { status.setAttribute('role','alert'); status.textContent = $tm(error.message); } }
            finally { busy(false); }
          });
          card.querySelector('[data-test-runtime]')?.addEventListener('click', async () => {
            if (dirty) { status.textContent = $t("请先保存修改，再测试已保存的配置。"); return; }
            busy(true); status.textContent = $t("正在实际调用模型（最长约 90 秒）…");
            try {
              const result = await api(`/api/settings/runtime-profiles/${encodeURIComponent(profile.id)}/test`, { method: 'POST', body: '{}' });
              if (form.isConnected && !result.ok) status.setAttribute('role','alert');
              if (form.isConnected) status.textContent = $t("{0} · {1} 秒", [
                result.ok ? $t("连接测试通过：已收到有效模型应答") : result.timedOut ? $t("连接测试超时") : $t("连接测试失败"),
                (result.durationMs / 1000).toFixed(1)
              ]);
            } catch (error) { if (form.isConnected) { status.setAttribute('role','alert'); status.textContent = $t("测试请求失败：{0}", [$tm(error.message)]); } }
            finally { busy(false); }
          });
        };
      }
    } catch (error) { if (container.isConnected) { runtimeLoaded = false;
      setHtml(container, html`<p role="alert">${error.message}</p><button class="small-button" data-retry-runtime>${$t("重新读取")}</button>`); } }
  }

  async function loadWorkspace() {
    const container = root.querySelector("[data-workspace-config]");
    workspaceLoaded = true;
    setHtml(container, skeleton($t("正在读取配置…")));
    try {
      const result = await api("/api/settings/workspace");
      if (!container.isConnected) return;
      if (remoteWorkspace) {
        setHtml(container, html`<div class="settings-group"><h4>${$t("存储位置")}</h4><div class="settings-box">${[[$t("工作目录"),result.workspaceRoot],[$t("配置目录"),
          result.configurationRoot]].map(([label,path])=>html`<div class="settings-row"><strong>${label}</strong><code>${path || '—'}</code></div>`)}</div></div>`);
        return;
      }
      setHtml(container, html`<div class="settings-group"><h4>${$t("存储位置")}</h4><form id="workspace-settings-form"><div class="settings-box"><div class="settings-row settings-row-wrap"><div
        class="settings-row-text"><label for="default-workspace-root">${$t("工作目录")}</label><small>${$t("任务工作文件、沟通附件和执行资料保存在此目录。")}</small></div><div class="form-field settings-workspace-input">\
<input id="default-workspace-root" name="workspaceRoot" value="${(workspaceLocation=result.workspaceRoot) || ""}" spellcheck="false" required /><div class="field-error"
        role="alert"></div></div></div><div class="settings-row"><div class="settings-row-text"><strong>${$t("业务资料")}</strong><code data-business-root>${result.businessRoot ||
        ''}</code></div><button type="button" class="ghost-button" data-copy-setting="[data-business-root]">${$t("复制")}</button>${globalThis.window?.batonDesktop?.openWorkspaceDirectory ?
        html`<button type="button" class="small-button" data-open-workspace>${$t("打开业务资料目录")}</button>` : ''}</div><div class="settings-row"><div class="settings-row-text"><strong>${$t(
        "数据库")}</strong><code data-database-path>${result.databasePath || ''}</code></div><button type="button" class="ghost-button" data-copy-setting="[data-database-path]">${$t(
        "复制")}</button></div><div class="settings-row"><div class="settings-row-text"><strong>${$t("配置目录")}</strong><code data-configuration-root>${result.configurationRoot ||
        ''}</code></div><button type="button" class="ghost-button" data-copy-setting="[data-configuration-root]">${$t("复制")}</button></div></div><p class="field-hint">${$t(
        "原目录的文件会保留。切换后将清除全部任务、运行历史和沟通会话，保留员工、角色、团队、工作流、自动化配置和账号。")}</p><div class="form-actions"><span data-workspace-status role="status"></span><button class="small-button" type="submit"
        disabled>${$t("切换工作目录")}</button></div></form></div>`);
      const form = container.querySelector("form");
      form.elements.workspaceRoot.addEventListener('input', () => { form.querySelector('[type="submit"]').disabled = form.elements.workspaceRoot.value.trim() === workspaceLocation; });
      form.addEventListener("submit", async (event) => {
        event.preventDefault(); clearInvalid(form);
        const button = form.querySelector('[type="submit"]'), status = form.querySelector("[data-workspace-status]");
        button.disabled = true; status.textContent = "";
        try {
          const workspaceRoot = form.elements.workspaceRoot.value.trim();
          if (!await confirmDialog({
            title:$t("切换工作目录"), message:$t("切换到「{0}」后，将永久清除全部任务、运行历史和沟通会话。原目录文件、员工、角色、团队、工作流、自动化配置和账号会保留。",[workspaceRoot]),
            confirmLabel:$t("切换并清除记录"), danger:true
          })) return;
          const saved = await api("/api/settings/workspace", {method:"PUT", body:JSON.stringify({workspaceRoot,clearTaskHistory:true})});
          if (!form.isConnected) return;
          if (saved.restarting) {
            status.textContent = $t("正在切换工作目录并重启服务…");
            return;
          }
          onWorkspaceSaved(saved);
          workspaceLocation = form.elements.workspaceRoot.value = saved.workspaceRoot;
          status.textContent = $t("当前已使用此数据目录。");
        } catch (error) { if (form.isConnected) setInvalid(form.elements.workspaceRoot, error.message); }
        finally { button.disabled = Boolean(status.textContent) || form.elements.workspaceRoot.value.trim() === workspaceLocation; }
      });
    } catch (error) {
      if (container.isConnected) setHtml(container, html`<p role="alert">${error.message}</p><button class="small-button" data-retry-workspace>${$t("重新读取")}</button>`);
    }
  }

  function syncPreferences() {
    if (!root) return;
    const preferences = getPreferences();
    for (const input of root.querySelectorAll('[data-search-shortcut]')) input.value = getSearchShortcuts()[input.dataset.searchShortcut].slice(1);
    root.querySelectorAll('[name="theme"]').forEach((input) => { input.checked = input.value === preferences.theme; });
    root.querySelectorAll('[name="directoryTheme"]').forEach((input) => { if (input.tagName === 'SELECT') input.value = preferences.directoryTheme; else input.checked = input.value === preferences.directoryTheme; });
    root.querySelectorAll("[data-nav-visible]").forEach((input) => { input.checked = !preferences.hiddenViews.includes(input.dataset.navVisible); });
    root.querySelectorAll("[data-display-option]").forEach((input) => { input.checked = preferences[input.dataset.displayOption]; });
  }

  async function changeSearchShortcuts(next) {
    const controls = root.querySelectorAll('[data-search-shortcut], [data-reset-shortcuts]');
    controls.forEach(control => { control.disabled = true; });
    try { await setSearchShortcuts(next); }
    catch (error) { notify(hostErrorText(error), true); }
    finally { controls.forEach(control => { control.disabled = false; }); syncPreferences(); }
  }

  function changePreferences(value) {
    const saved = updatePreferences(value);
    const status = root.querySelector("[data-preferences-status]");
    status.textContent = saved ? $t("✓ 已保存到当前客户端。") : $t("仅本次生效：当前环境无法保存偏好，刷新后可能恢复默认。");
    status.classList.toggle("error", !saved);
    status.classList.toggle("saved", saved);
    syncPreferences();
  }

  function inputClear(container) {
    container.querySelectorAll('input[type="password"]').forEach((input) => { input.value = ""; });
  }

  const remoteWorkspace = Boolean(globalThis.document?.querySelector('meta[name=baton-remote-workspace]'));
  async function loadCurrentWorkspace() {
    const panel = root?.querySelector('[data-current-workspace]');
    if (!panel) return;
    try {
      const info = await api('/api/settings/current-workspace');
      if (!panel.isConnected) return;
      const devices = info.devices || [];
      const row = (title,value) => html`<div class="settings-row"><div class="settings-row-text"><strong>${title}</strong></div><span class="workspace-value">${value || '—'}</span></div>`;
      const expanded = panel.querySelector("details")?.open;
      setHtml(panel, html`<div class="settings-group"><h4>${$t("当前工作空间")}</h4><div class="settings-box">
        ${row($t("名称"),info.name)}${row($t("当前账号"),info.username)}
        ${info.origin ? row(info.local ? $t("工作空间地址") : $t("登录地址"),info.origin) : ''}${info.connectionError ? row($t("无法连接"),
          info.connectionError) : ''}${info.fingerprint ? html`<details class="workspace-cert" ${expanded ? 'open' : ''}><summary class="settings-row"><span class="settings-row-text"><strong>${
          $t("证书指纹")}</strong></span><span class="workspace-chevron" aria-hidden="true">›</span></summary><code>${info.fingerprint}</code></details>` : ''}</div></div>
        <div class="settings-group"><h4>${$t("当前账号登录的设备")}</h4><div class="settings-box">
        ${devices.map(item => {
          const address = item.lastAddress?.replace(/^::ffff:/i, '') || $t("IP 未记录");
          return html`<div class="settings-row workspace-device">
            <div class="settings-row-text"><strong title="${item.label}">${item.label}</strong></div>
            <span class="device-address" title="${address}">${address}</span>
            <span>${item.access === 'relay' ? 'Relay' : $t("直连")}</span>
            ${item.id === info.deviceId ? html`<span>${$t("当前设备")}</span>` : info.local ? html`<button class="small-button danger" data-revoke-session="${item.id}">${$t("移除")}</button>` : ''}
          </div>`;
        })}</div></div>`);
      panel.onclick = async event => {
        const button = event.target.closest('[data-revoke-session]');
        if (!button || button.disabled) return;
        const item = devices.find(device => device.id === button.dataset.revokeSession);
        if (!item || !await confirmDialog({title:$t("移除设备"),message:$t("移除「{0}」后需要重新登录或配对。",[item.label]),confirmLabel:$t("移除"),danger:true})) return;
        button.disabled = true;
        try {
          await api('/api/account/devices/'+encodeURIComponent(item.id),{method:'DELETE'});
          await loadCurrentWorkspace();
        } catch(error) { notify(error.message,true); button.disabled = false; }
      };
      // Remote access is managed only from the Mac's own local session.
      const remote = root.querySelector('[data-remote-access]');
      if (remote) {
        remote.hidden = !(info.local && !remoteWorkspace);
        if (remote.hidden) remoteAccessUI?.hide(); else if (currentPage === "workspaces") remoteAccessUI?.show();
      }
    } catch (error) { if (panel.isConnected) panel.textContent = error.message; }
  }
  function mount(target, page = "general") {
    if (page === "devices" || page === "workspace") page = "workspaces";
    const host = globalThis.window?.batonDesktop;
    if (root !== target) {
      root = target;
      setHtml(root, html`<div class="settings-layout">
        <nav class="settings-nav" aria-label="${$t("设置分类")}">${[
          [$t("通用"),['general','appearance','notifications','workspaces']],[$t("集成"),['runtime','cli']],[$t("系统"),['updates','logs']]
        ].map(([group,ids]) => html`<div class="settings-nav-group"><span>${group}</span>${ids.map(id =>
          html`<button type="button" data-settings-page="${id}">${settingsIcon(id)}${SETTINGS_PAGES[id]}</button>`)}</div>`)}</nav>
        <div class="settings-content">
          <section class="settings-section" data-settings-panel="general" hidden>
            <h3>${$t("常规")}</h3><p class="settings-description">${$t("常规设置即时生效，自动保存在当前客户端。")}</p>
            <div class="settings-group"><h4>${$t("语言")}</h4><div class="settings-box"><form data-language-form class="settings-row"><div class="settings-row-text"><strong><label
              for="settings-language">${$t("界面语言")}</label></strong><small data-language-status>${$t("切换后界面立即重新加载；跟随系统使用 macOS 首选语言。")}</small></div><select id="settings-language" name="language"
              disabled>${LANGUAGE_PREFERENCES.map(value => html`<option value="${value}">${value === "system" ? $t("跟随系统") : LOCALE_NAMES[value]}</option>`)}</select></form></div></div>
            ${host?.searchShortcuts ? html`<div class="settings-group" data-search-shortcuts><div class="runtime-field-heading"><h4>${$t("快捷键")}</h4><button type="button" class="text-action" data-reset-shortcuts>${$t("恢复默认")}</button></div><div class="settings-box">
              ${[['tasks',$t("搜索任务")],['chats',$t("搜索会话")]].map(([key,label]) => html`<div class="settings-row"><label class="settings-row-text" for="shortcut-${key}"><strong>${label}</strong></label>
                <div class="shortcut-binding"><select aria-label="${label} · ${$t("修饰键")}"><option>CMD</option></select><input id="shortcut-${key}" data-search-shortcut="${key}" aria-label="${label} · A–Z" autocomplete="off" spellcheck="false" autocapitalize="characters" /></div></div>`)}
              </div><p class="field-hint">${$t("单独按住 ⌘ 一秒，可查看当前可用的快捷键。")}</p></div>` : ''}
            <div class="settings-group"><h4>${$t("窗口")}</h4><div class="settings-box"><form data-close-form class="settings-row"><div class="settings-row-text"><strong>${$t("关闭主窗口时")}</strong><small>${$t("可从 Baton 菜单退出程序。")}</small></div><fieldset class="settings-radio-group settings-segmented"><legend class="visually-hidden">${$t("关闭主窗口时")}</legend><label class="settings-radio-option"><input type="radio" name="closeMode" value="quit" disabled /><span>${$t("退出程序")}</span></label><label class="settings-radio-option"><input type="radio" name="closeMode" value="tray" disabled /><span>${$t("保留在菜单栏")}</span></label></fieldset><button class="primary-button compact" type="submit" disabled>${$t("保存")}</button></form></div><p data-close-status class="settings-status" role="status">${$t("正在读取客户端偏好…")}</p><button class="small-button" data-close-retry hidden>${$t("重试")}</button></div>

            <div class="settings-group"><h4>${$t("账号")}</h4><div class="settings-box"><div class="settings-row"><span class="settings-account-avatar" aria-hidden="true">${$t("我")}</span><div class="settings-row-text"><strong data-settings-account>${$t("本机管理员")}</strong><small>${$t("本机单管理员 · CLI 与客户端共用登录授权。")}</small></div><button type="button" class="small-button" id="logout-button">${$t("退出登录")}</button></div></div></div>
          </section>
          <section class="settings-section" data-settings-panel="appearance" aria-labelledby="appearance-title" hidden>
            <h3 id="appearance-title">${$t("外观")}</h3><p class="settings-description">${$t("外观与展示偏好保存在当前客户端，选择后立即生效。")}</p>
            <div class="settings-group"><h4>${$t("外观模式")}</h4><fieldset class="theme-options appearance-options"><legend class="visually-hidden">${$t("外观模式")}</legend>${THEMES.map(({id,label,
              description}) => html`<label class="theme-option" title="${description}"><span class="theme-preview ${id}" aria-hidden="true"><i></i><span><b></b><em></em><em></em></span></span>\
<span class="theme-option-label"><strong>${label}</strong><input type="radio" name="theme" value="${id}" /></span></label>`)}</fieldset></div>
            <div class="settings-group"><h4>${$t("显示")}</h4><div class="settings-box"><label class="settings-row"><span class="settings-row-text"><strong>${$t("工作目录图标")}</strong><small>${$t(
              "文件树图标与选中文件的内容配色；不影响协作和控制台。")}</small></span><select name="directoryTheme" aria-label="${$t("工作目录主题")}">${DIRECTORY_THEMES.map(theme => html`<option value="${theme.id}">${
              theme.label}</option>`)}</select></label><label class="settings-row settings-toggle"><span class="settings-row-text"><strong>${$t("协作记录控制台图标")}</strong></span><input type="checkbox" role="switch" data-display-option="showRecordConsole" /></label></div></div>
            <div class="settings-group"><div class="settings-section-heading"><h4 id="navigation-title">${$t("侧栏展示")}</h4><button type="button" class="ghost-button" data-reset-navigation>${$t(
              "恢复默认")}</button></div><p class="settings-description">${$t("设置始终显示。隐藏入口不影响已有链接、任务执行或访问权限。")}</p><div class="navigation-options">${NAVIGATION.filter(item=>!["teams","roles","mcp-marketplace"].includes(item.id)).map(({id,
              label}) => html`<label class="settings-toggle"><span>${label}</span><input type="checkbox" role="switch" data-nav-visible="${id}" aria-label="${$t("显示{0}",
              [label])}" /></label>`)}</div><div class="settings-box settings-navigation-details">${[['showGroups',$t("分组标题"),$t("工作 / 组织 / 扩展；空分组自动隐藏。")],['showIcons',$t("导航图标"),
              $t("窄窗口始终保留图标，方便识别入口。")]].map(([id,label,hint]) => html`<label class="settings-row settings-toggle"><span class="settings-row-text"><strong>${label}</strong><small>${
              hint}</small></span><input type="checkbox" role="switch" data-display-option="${id}" aria-label="${$t("显示{0}", [label])}" /></label>`)}</div></div>
            <div class="settings-group"><h4>${$t("提醒")}</h4><div class="settings-box">${[['showCounts',$t("任务待处理提醒"),$t("只显示待你回复、验收或处理的任务数；零值不显示。")],['showUnread',$t("沟通未读提醒"),
              $t("显示员工新回复的未读数；看到最新记录后清零。")]].map(([id,label,hint]) => html`<label class="settings-row settings-toggle"><span class="settings-row-text"><strong>${label}</strong><small>${
              hint}</small></span><input type="checkbox" role="switch" data-display-option="${id}" aria-label="${$t("显示{0}", [label])}" /></label>`)}</div></div>
            <p class="settings-save-status" data-preferences-status role="status">${$t("外观和展示偏好自动保存在当前客户端。")}</p>
          </section>
          <section class="settings-section" data-settings-panel="workspaces" hidden>
            <h3>${$t("工作空间")}</h3>
            <div data-current-workspace></div>
            <div data-remote-access data-local-only hidden></div>
            <div class="settings-group" data-local-only><h4>${$t("本机服务")}</h4><div class="settings-box"><label class="settings-row settings-toggle"><span class="settings-row-text"><strong>${$t("常驻后台运行")}</strong><small data-resident-status role="status">${$t("正在读取本机服务…")}</small></span><input type="checkbox" role="switch" data-resident-toggle aria-label="${$t("常驻后台运行")}" disabled /></label></div></div>
            <div data-workspace-config></div>
            <div class="settings-group" role="group" data-storage-panel aria-labelledby="storage-title">
              <div class="settings-section-heading"><h4 id="storage-title">${$t("存储")}</h4>
                <button type="button" class="ghost-button" data-storage-refresh>${$t("刷新用量")}</button></div>
              <div class="settings-box" data-storage-items hidden></div><p class="field-hint" role="status">${$t("刷新以查看存储用量。")}</p>
            </div>
            <div class="settings-group" data-local-only><h4 id="data-management-title">${$t("危险操作")}</h4><div class="settings-box settings-danger-zone"><div class="settings-row"><div class="settings-row-text"><strong>${$t("清除所有数据")}</strong><small>${$t("删除业务数据库和整个当前工作目录，保留设置与登录。")}</small></div><button type="button" class="small-button danger" data-reset-all>${$t("清除所有数据")}</button></div></div><p class="field-hint">${$t("包括当前工作目录中的所有文件和业务记录；配置目录中的账号、认证、Runtime、插件、MCP、Git 凭据、偏好和日志保留。")}</p></div>
          </section>
          <section class="settings-section" data-settings-panel="runtime" aria-labelledby="runtime-title" hidden>
            <h3 id="runtime-title">${$t("运行时")}</h3><p class="settings-description">${$t("启用的运行时可被员工选择。模型与思考等级留空时使用 CLI 默认配置，保存后用于之后的调用。")}</p><div class="repository-access-grid settings-box" data-runtime-config></div>
          </section>
          <section class="settings-section" data-settings-panel="cli" hidden>
            <h3>CLI</h3><p class="settings-description" data-cli-example>${$t("在终端中使用 baton 配置员工、团队、工作流、插件与 MCP，创建和查询任务。")}</p>
            <div class="settings-group"><div class="settings-box"><div class="settings-row"><span class="settings-provider-icon" aria-hidden="true">${settingsIcon('cli')}</span><div class="settings-row-text"><strong data-cli-example>baton</strong><small data-cli-status role="status">${$t("正在检查 CLI 安装…")}</small></div><div class="settings-row-controls"><button type="button" class="ghost-button" data-cli-refresh>${$t("刷新")}</button><button type="button" class="small-button" data-cli-install disabled>${$t("安装 CLI")}</button></div></div><pre class="settings-paths" data-cli-paths></pre></div></div>
            <div class="settings-group"><h4>${$t("快速开始")}</h4><pre class="settings-code" data-cli-example>baton help\nbaton schema agents\nbaton tasks list --json</pre></div>
          </section>
          <section class="settings-section" data-settings-panel="updates" hidden>
            <h3>${$t("更新")}</h3><p class="settings-description">${$t("选择更新渠道，管理版本提醒和安装。")}</p>
            <section class="settings-group settings-update-module" aria-labelledby="app-update-title"><h4 id="app-update-title">${$t("应用")}</h4><div class="settings-box"><div class="settings-row"><img src="/icons/application-ui.png" alt="" width="28" height="28"><div class="settings-row-text"><strong>Baton</strong><small><span data-app-version>${$t("正在读取当前版本…")}</span> · <a data-app-github href="https://github.com/dengdai68/Baton" target="_blank" rel="noopener noreferrer">GitHub</a></small></div><button type="button" class="small-button" data-app-update-check>${$t("检查更新")}</button></div><label class="settings-row settings-toggle"><span class="settings-row-text"><strong>${$t("自动更新")}</strong><small>${$t("发现新版本后自动下载，下载完成后提醒你安装。")}</small></span><input type="checkbox" role="switch" data-app-update-automatic aria-label="${$t("自动更新")}" disabled /></label><form class="settings-row" data-app-update-channel-form><div class="settings-row-text"><strong><label for="settings-update-channel">${$t("更新渠道")}</label></strong><small>${$t("稳定版只接收正式版；Beta 版同时接收测试版。切换后立即检查，不会降级。")}</small></div><select id="settings-update-channel" name="updateChannel" data-app-update-channel disabled><option value="stable">${$t("稳定版（正式版）")}</option><option value="beta">${$t("Beta 版（测试版）")}</option></select></form><div class="settings-row"><div class="settings-row-text"><small data-app-update-status role="status" aria-live="polite">${$t("正在读取更新状态…")}</small></div><div class="settings-row-controls"><button type="button" class="primary-button compact" data-app-update-download hidden>${$t("下载更新")}</button><button type="button" class="primary-button compact" data-app-update-install hidden>${$t("重启并安装")}</button></div></div><div class="app-update-progress-row" data-app-update-progress hidden><progress class="app-update-progress" max="100" value="0" aria-label="${$t("安装包下载进度")}"></progress><span data-app-update-percent aria-hidden="true">0%</span></div></div><p class="field-hint" data-app-update-note></p></section>
          </section>
          <section class="settings-section" data-settings-panel="notifications" hidden></section>
          <section class="settings-section" data-settings-panel="logs" hidden>
            <h3>${$t("运行日志")}</h3><p class="settings-description">${$t("任务、私聊、群聊与本机服务的详细诊断写入本机文件，这里只显示路径。")}</p>
            <div class="settings-group"><div class="settings-box"><div class="settings-row"><div class="settings-row-text"><strong>${$t("日志目录")}</strong><code data-log-directory>${$t("正在读取…")}</code></div><div class="settings-row-controls"><button class="ghost-button" data-copy-setting="[data-log-directory]">${$t("复制")}</button><button class="small-button" data-logs-refresh>${$t("刷新路径")}</button></div></div><div class="settings-row"><div class="settings-row-text"><strong>${$t("当前服务日志")}</strong><code data-log-file>${$t("正在读取…")}</code></div><button class="ghost-button" data-copy-setting="[data-log-file]">${$t("复制")}</button></div></div><p class="settings-status" data-log-status role="status">${$t("正在读取…")}</p></div>
            <div class="settings-note"><strong>${$t("排查「找不到 CLI」")}</strong><p>${$t("在日志中搜索")} <code>provider.launch_diagnostic</code>${$t("，其中包含实际 PATH、目录检查与逐项建议；原始错误在同次调用的")} <code>provider.spawn_error / provider.stderr</code> ${$t("中。分享日志前请检查敏感内容。")}</p></div>
            <details class="settings-explanation"><summary>${$t("保留策略")}</summary><p>${
              $t("JSONL 格式，保留错误原文、堆栈、进程退出信息及脱敏诊断输出。") +
              $t("每进程独立文件，10 MiB 分卷；旧文件按 256 MiB 总量、30 天期限清理，当前分卷保留。") +
              $t("默认位于 ~/.baton/logs/<实例标识>。请在运行服务的机器上打开路径。") +
              $t("旧版本未保存的错误无法恢复。")}</p></details>
          </section>
        </div></div>`);
      const layout = root.firstElementChild;
      api('/api/auth/session').then(account => { if (layout.isConnected && account.username) layout.querySelector('[data-settings-account]').textContent = account.username; }).catch(() => {});
      closePreferenceUI = createClosePreferenceUI(root.querySelector('[data-settings-panel="general"]'), globalThis.window?.batonDesktop);
      if (remoteWorkspace) root.querySelectorAll('[data-local-only]').forEach(section => {section.hidden=true;});
      residentServiceUI = createResidentServiceUI(root.querySelector('[data-settings-panel="workspaces"]'), globalThis.window?.batonDesktop);
      mountStoragePanel(root.querySelector('[data-storage-panel]'),{api,confirmDialog,readOnly:remoteWorkspace});
      if (!remoteWorkspace) remoteAccessUI = createRemoteAccessUI(root.querySelector('[data-remote-access]'), { api, notify, confirmDialog, onDirectAccessChanged: () => void loadCurrentWorkspace() });
      languagePreferenceUI = createLanguagePreferenceUI(root.querySelector('[data-settings-panel="general"]'), globalThis.window?.batonDesktop);
      const cliPanel = root.querySelector('[data-settings-panel="cli"]');
      cliInstallationUI = createCliInstallationUI(cliPanel, host);
      appUpdateUI = createAppUpdateUI(root.querySelector('[data-settings-panel="updates"]'), host);
      globalThis.window?.addEventListener("focus", refreshHostSettings);
      document.addEventListener("visibilitychange", syncRuntimePolling);
      layout.addEventListener("click", (event) => {
        const button = event.target.closest("button");
        if (button?.dataset.copySetting) {
          const value = layout.querySelector(button.dataset.copySetting)?.textContent?.trim();
          if (value && value !== $t("正在读取…")) {
            const write = host?.copyWorkspacePath || copyBrowserText;
            void write(value).then(() => notify($t("路径已复制。"))).catch(error => notify($t("复制失败：{0}", [hostErrorText(error)]), true));
          }
        }
        if (button?.hasAttribute('data-open-workspace')) void host?.openWorkspaceDirectory?.().catch(error => notify(hostErrorText(error), true));
        if (button?.hasAttribute("data-reset-all")) confirmDataReset();
        if (button?.dataset.settingsPage) navigate(button.dataset.settingsPage);
        if (button?.hasAttribute("data-logs-refresh")) loadLogs();
        if (button?.hasAttribute("data-retry-workspace")) loadWorkspace();
        if (button?.hasAttribute("data-retry-runtime")) loadRuntimes();
        if (button?.hasAttribute("data-reset-shortcuts")) void changeSearchShortcuts(host.searchShortcuts.defaults);
        if (button?.hasAttribute("data-reset-navigation")) {
          const defaults = normalizePreferences(null);
          changePreferences({ ...getPreferences(), hiddenViews: defaults.hiddenViews, showGroups: defaults.showGroups, showIcons: defaults.showIcons, showCounts: defaults.showCounts, showUnread: defaults.showUnread });
        }
      });
      layout.addEventListener('focusin', ({target}) => {
        if (target.matches('[data-search-shortcut]')) target.select();
      });
      layout.addEventListener('input', ({target, isComposing}) => {
        const key = target.dataset.searchShortcut;
        if (!key || isComposing || !target.value) return;
        if (!/^[A-Za-z]$/.test(target.value)) {
          notify($t("请输入一个 A–Z 字母"), true);
          syncPreferences(); target.select(); return;
        }
        const other = key === 'tasks' ? 'chats' : 'tasks', current = getSearchShortcuts();
        const value = '⌘' + target.value.toUpperCase();
        target.value = value.slice(1);
        if (current[key] !== value) void changeSearchShortcuts({...current, [key]:value, [other]:current[other] === value ? current[key] : current[other]});
      });
      layout.addEventListener('focusout', ({target}) => {
        if (target.dataset.searchShortcut && !target.value) syncPreferences();
      });
      layout.addEventListener("change", (event) => {
        const input = event.target, preferences = getPreferences();
        if (input.name === "theme") changePreferences({ ...preferences, theme: input.value });
        if (input.name === "directoryTheme") changePreferences({ ...preferences, directoryTheme: input.value });
        if (input.dataset.navVisible) changePreferences({ ...preferences, hiddenViews: input.checked ? preferences.hiddenViews.filter((id) => id !== input.dataset.navVisible) : [...preferences.hiddenViews, input.dataset.navVisible] });
        if (input.dataset.displayOption) changePreferences({ ...preferences, [input.dataset.displayOption]: input.checked });
      });
    }
    syncPreferences();
    root.querySelectorAll("[data-settings-page]").forEach((button) => {
      const selected = button.dataset.settingsPage === page || (page === "workspace" && button.dataset.settingsPage === "workspaces");
      button.classList.toggle("active", selected);
      if (selected) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    });
    root.querySelectorAll("[data-settings-panel]").forEach((panel) => { panel.hidden = panel.dataset.settingsPanel !== page; });
    if (currentPage !== page) {
      ++logRequest; currentPage = page;
      syncRuntimePolling(page === "runtime");
      clearInterval(deviceRefreshTimer);
      remoteAccessUI?.hide();
      if (page === "workspaces") {
        void loadCurrentWorkspace();
        deviceRefreshTimer=setInterval(()=>{if (!document.hidden) void loadCurrentWorkspace();},15000);
      }
      refreshHostSettings();
      if (page === "notifications") void mountNotificationSettings(root.querySelector('[data-settings-panel="notifications"]'),{api,readOnly:remoteWorkspace});
      if (page === "logs") loadLogs();
    }
    if (page === "workspaces" && !workspaceLoaded) loadWorkspace();
    if (page === "runtime" && !runtimeLoaded) loadRuntimes();

    root.querySelector("[data-preferences-status]").hidden = page !== "appearance";
  }

  function unmount() {
    globalThis.window?.removeEventListener("focus", refreshHostSettings);
    closePreferenceUI?.dispose(); closePreferenceUI = null; languagePreferenceUI?.dispose(); languagePreferenceUI = null; residentServiceUI?.dispose(); residentServiceUI = null;
    cliInstallationUI?.dispose(); cliInstallationUI = null;
    appUpdateUI?.dispose(); appUpdateUI = null;
    remoteAccessUI?.dispose(); remoteAccessUI = null;
    ++logRequest;
    currentPage = null;
    document.removeEventListener("visibilitychange", syncRuntimePolling);
    syncRuntimePolling();
    runtimeRefreshers.clear();
    if (root) { closeFloatingLists(root); inputClear(root); root.replaceChildren(); }
    clearInterval(deviceRefreshTimer);
    root = null; workspaceLoaded = false; runtimeLoaded = false;
  }
  return { mount, unmount, syncPreferences };
}

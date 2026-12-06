import {$t,$tm} from '../client/i18n.mjs';
import {usageSummary} from '../client/usage.mjs';

// Model names and task titles are data and always escaped at the markup boundary.
export function usageRanking(rows,escape) {
  if (!rows?.length) return '<p class="field-hint">'+$t("未记录")+'</p>';
  return '<ol class="usage-ranking">'+rows.map(row => {
    const title = [row.provider,row.label || $t("未记录")].filter(Boolean).join(' / ');
    return '<li><strong>'+escape(title)+'</strong><span>'+escape(usageSummary(row))+'</span></li>';
  }).join('')+'</ol>';
}

// Use the workspace's existing disclosure state to retain keyboard/scroll behavior on refresh.
export function taskUsageMarkup(report,open,escape) {
  return `<details data-workspace-disclosure="usage" ${open ? 'open' : ''}>
    <summary>${$t("任务用量")} · ${escape(usageSummary(report?.totals))}</summary>
    <h5>${$t("按员工")}</h5>${usageRanking(report?.groups.agent,escape)}
    <h5>${$t("按模型")}</h5>${usageRanking(report?.groups.model,escape)}</details>`;
}

// The user's inclusive last calendar day becomes an exclusive local midnight for the API.
function dateBound(value,nextDay) {
  const date = new Date(value+'T00:00:00');
  if (nextDay) date.setDate(date.getDate()+1);
  return date.toISOString();
}

// Mount the report on demand. Ignore results from older selections or a removed settings panel.
export function mountUsage(panel,api,escape) {
  panel.innerHTML = `<h3>${$t("用量")}</h3>
    <form class="usage-controls"><label>${$t("时间范围")} <select name="period"><option value="today">${$t("今日")}</option>
    <option value="7d">${$t("近 7 天")}</option><option value="30d" selected>${$t("近 30 天")}</option><option value="custom">${$t("自定义")}</option></select></label>
    <label hidden>${$t("开始日期")} <input type="date" name="from" required></label><label hidden>${$t("结束日期")} <input type="date" name="to" required></label>
    <label>${$t("排行")} <select name="by"><option value="agent">${$t("按员工")}</option><option value="model">${$t("按模型")}</option>
    <option value="task">${$t("按任务")}</option></select></label></form><div aria-live="polite"></div>`;
  const form = panel.querySelector('form'), {period,from,to,by} = form.elements, output = form.nextElementSibling;
  let request = 0;
  const refresh = async () => {
    const serial = ++request, custom = period.value === 'custom';
    const query = new URLSearchParams({by:by.value});
    from.parentElement.hidden = to.parentElement.hidden = !custom;
    if (custom) {
      if (!from.value || !to.value || from.value > to.value) { output.textContent = $t("请选择有效的起止日期"); return; }
      query.set('from',dateBound(from.value,false));
      query.set('to',dateBound(to.value,true));
    } else query.set('period',period.value);
    output.textContent = $t("正在读取…");
    try {
      const report = await api('/api/usage?'+query);
      if (serial !== request || !output.isConnected) return;
      output.innerHTML = `<div class="settings-group"><h4>${$t("合计")}</h4><p>${escape(usageSummary(report.totals))}</p>
        <h4>${$t("排行")}</h4>${usageRanking(report.groups[by.value],escape)}</div>`;
    } catch (error) { if (serial === request) output.textContent = $tm(error.message); }
  };
  form.onsubmit = event => { event.preventDefault(); void refresh(); };
  form.onchange = refresh;
  void refresh();
}

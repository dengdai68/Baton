import { confirmDialog } from './dialogs.mjs';
import { $t } from '/client/i18n.mjs';
import { runtimeLabel } from '/client/runtime-providers.mjs';
import { html, setHtml } from '../html.mjs';
import { api } from './api.mjs';
import { initialsOf, loadVendor, pill } from './components.mjs';

const base = '/api/missions';
const tabs = ['概览', '协作', '任务', '文件', '应用', '分工'];
const when = (value) =>
  value
    ? new Date(value).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    : '';
const paths = {
  back: 'M14 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  go: 'M6 18L18 6M7 6h11v11',
  refresh: 'M20 6v5h-5M4 18v-5h5M20 11a8 8 0 0 0-14-4M4 13a8 8 0 0 0 14 4',
  pause: 'M8 5v14M16 5v14',
  end: 'M5 5h14v14H5z',
  play: 'M6 4l13 8-13 8z',
  send: 'M12 20V4m-7 7 7-7 7 7',
  clip: 'M20 11l-9 9a5.5 5.5 0 0 1-8-8l10-10a4 4 0 0 1 6 6L9 18a2.1 2.1 0 0 1-3-3l9-9',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5',
  target: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 11v2',
  tasks: 'M5 4h14v16H5zM8 12l3 3 5-6',
  file: 'M5 3h9l5 5v13H5zM13 3v6h6M9 13h6M9 17h4',
  folder: 'M2 6V4h7l3 3h10v13H2V6z',
  close: 'M6 6l12 12M6 18L18 6',
  chat: 'M3 4h18v13H9l-6 4zM7 9h10M7 13h6',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2',
};
const icon = (k) =>
  html`
    <svg
      class="ms-icon"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="${paths[k]}" />
    </svg>
  `;
const status = {
  waiting: '等待反馈',
  paused: '已暂停',
  ended: '已结束',
  queued: '等待跟进',
  running: '执行中',
  failed: '执行失败',
  completed: '已完成',
  cancelled: '已取消',
  awaiting_acceptance: '待验收',
  deleted: '已删除',
  planning: '规划中',
  review: '审核中',
  awaiting_clarification: '待澄清',
  scheduled: '已安排',
  busy: '任务执行中',
};
function phase(m) {
  let s = m.status === 'active' ? m.phase : m.status;
  if (s === 'waiting') {
    if (m.tasks?.some((t) => t.running.length || t.status === 'running')) s = 'busy';
    else if (m.tasks?.some((t) => t.status === 'awaiting_acceptance')) s = 'awaiting_acceptance';
    else if (m.nextAt) s = 'scheduled';
  }
  return pill(({ scheduled: 'planning', queued: 'planning', busy: 'running' })[s] || s, $t(status[s] || s));
}
const empty = (text) =>
  html`
    <div class="ms-empty">${text}</div>
  `;
const title = (m) => m.objective.split(/[。！？\n]|\.\s/).find((s) => s.trim()) || m.objective;
const member = (m, id) => m.members.find((a) => a.id === id);
const name = (m, id) => member(m, id)?.name || $t("未指定");
const filename = (path) => path.split('/').pop().replace(/^[a-f\d-]{36}-/i, '');
const avatar = (a) =>
  html`
    <span aria-hidden="true" class="ms-av ms-${a.user
      ? 'blue'
      : ['violet', 'cyan', 'blue', 'orange', 'green'][[...a.name].reduce((n, c) => n + c.codePointAt(0), 0) % 5]}">${initialsOf(a)}</span>
  `;
const fileLink = (path) =>
  html`
    <button class="ms-link" title="${path}" data-file="${path}">${icon('file')}<span>${filename(path)}</span>${icon('go')}</button>
  `;
const taskRow = (m, t) =>
  html`
    <button class="ms-row" data-open-run="${t.runId}">
      ${icon('tasks')}<span class="ms-grow"><strong>${t.title}</strong><small>${name(m, t.managerAgentId)} · ${$t("经理")}
        ${t.running.length ? ' · ' + t.running.map((id) => name(m, id)).join('、') + ' ' + $t("执行中") : ''}</small></span>${pill(
          t.status,
          $t(status[t.status] || t.status),
        )}${icon('right')}
      </button>
    `;
  function owners(m, item) {
    const task = m.tasks.find((t) => t.key === item?.taskKey);
    return html`
      <div class="ms-line ms-note">
        ${member(m, item?.authorId) ? $t("作者") + ' · ' + name(m, item.authorId) : $t("作者未登记")} ${member(m, item?.ownerId)
          ? $t("维护") + ' · ' + name(m, item.ownerId)
          : ''} ${task
          ? html`
            <button class="ms-link" data-open-run="${task.runId}"><span>${task.title}</span>${icon('go')}</button>
          `
          : ''}
      </div>
    `;
  }

  async function chart(m, path, c) {
    if (typeof c?.title !== 'string' || !c.title || typeof c.source !== 'string' || !c.source) throw Error();
    if (c.dateColumn) {
      const file = await api(path + '/file?path=' + encodeURIComponent(c.source));
      const rows = JSON.parse(file.content), sums = new Map();
      if (!Array.isArray(rows)) throw Error();
      const ratio = !!(c.numerator && c.denominator);
      for (const row of rows) {
        const date = row[c.dateColumn], a = row[ratio ? c.numerator : c.valueColumn], b = ratio ? row[c.denominator] : 1;
        if (typeof date !== 'string' || !Number.isFinite(a) || !Number.isFinite(b) || b < 0) throw Error();
        const prev = sums.get(date) || [0, 0];
        sums.set(date, [prev[0] + a, prev[1] + b]);
      }
      c.points = [...sums.keys()].sort().flatMap((date) => {
        const [a, b] = sums.get(date);
        return b ? [{ date, value: ratio ? 100 * a / b : a }] : [];
      });
      if (ratio) c.unit = '%';
    }
    if (!Array.isArray(c.points)) throw Error();
    const points = c.points.filter((p) => Number.isFinite(p?.value) && typeof p.date === 'string').sort((a, b) =>
      a.date.localeCompare(b.date)
    ).slice(-90);
    if (!points.length) throw Error();
    return { ...c, points };
  }
  const fmt = (n) => n.toLocaleString(undefined, { maximumFractionDigits: Math.abs(n) > 0 && Math.abs(n) < 0.01 ? 6 : 2 });
  function graph(m, c) {
    const { points: p, unit = '' } = c;
    const min = Math.min(...p.map((v) => v.value)), max = Math.max(...p.map((v) => v.value));
    const span = (max - min) || Math.abs(min) * .2 || 1;
    const scale = 10 ** Math.floor(Math.log10(span / 4));
    const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15].map((x) => x * scale).find((x) =>
      Math.floor(min / x) * x + x * 4 >= max && x * 4 >= span
    );
    const half = step * 2,
      mid = Math.max(Math.ceil(max / step) - 2, Math.min(Math.floor(min / step) + 2, Math.round((min + max) / (2 * step)))) * step;

    const x = (i) => p.length === 1 ? 50 : i * 100 / (p.length - 1);
    const y = (i) => 50 + (mid - p[i].value) * 50 / half;
    const line = p.map((_, i) => x(i) + ',' + y(i)).join(' ');
    const date = (d) => d.replace(/^\d{4}-/, '').replace('-', '/');
    return html`
      <div class="ms-graph" role="group" aria-label="${c.title}">
        ${[0, 25, 50, 75, 100].map((v) =>
          html`
            <div class="ms-grid" style="top:${v}%"><span>${fmt(mid + (50 - v) * half / 50)}${unit === '%' ? '%' : ''}</span></div>
          `
        )}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="ms-fill" x1="0" x2="0" y1="0" y2="1">
              <stop stop-color="currentColor" stop-opacity=".18" />
              <stop offset="1" stop-color="currentColor" stop-opacity=".01" />
            </linearGradient>
          </defs>
          ${p.length > 1
            ? html`
              <polygon fill="url(#ms-fill)" points="0,100 ${line} 100,100" />
              <polyline
                points="${line}"
                stroke="currentColor"
                stroke-width="2.2"
                vector-effect="non-scaling-stroke"
                stroke-linejoin="round"
                fill="none"
              />
            `
            : ''}
        </svg>
        ${p.map(({ date: d, value }, i) => {
          const label = d + ' · ' + value.toLocaleString(undefined, { maximumFractionDigits: 6 }) + unit;
          const edge = i === p.length - 1 || i === 0;
          return html`
            <button
              class="ms-point"
              aria-label="${label}"
              data-edge="${x(i) < 22 ? 'left' : x(i) > 78 ? 'right' : 'center'}"
              style="left:${x(i)}%;width:${100 / Math.max(1, p.length - 1)}%;--position:${y(i)}%"
            >
              <i></i><span>${label}</span>
            </button>
            ${edge || i % Math.ceil(p.length / 5) === 0 && x(i) < 86
              ? html`
                <small style="left:${x(i)}%">${date(d)}</small>
              `
              : ''}
          `;
        })}
      </div><div class="ms-line ms-source"><div class="ms-line"><small>${c.dateColumn
        ? (c.denominator ? c.numerator + ' ÷ ' + c.denominator : $t("每日合计"))
        : $t("团队提供")}</small>${fileLink(c.source)}</div>${owners(m, c)}</div>
    `;
  }
  async function dashboard(m, path, listing) {
    if (!listing.entries.some((e) => e.name === 'overview.json') && !listing.nextOffset) return '';
    let file;
    try {
      file = await api(path + '/file?path=overview.json');
      const { charts } = JSON.parse(file.content);
      if (!charts?.length) return '';
      if (!Array.isArray(charts)) throw Error();
      const data = await Promise.all(charts.slice(0, 12).map((c) => chart(m, path, c).catch(() => null)));
      const current = data[metric] ? metric : data.findIndex(Boolean);
      const selected = data[current];
      return html`
        <section class="ms-board">
          <div class="ms-line"><h3>${$t("关键指标")}</h3><small>${selected
            ? selected.points[0].date + ' – ' + selected.points.at(-1).date
            : ''}</small></div>
          <div class="ms-metrics">${data.map((c, i) => {
            if (!c) {
              return html`
                <button data-file="overview.json">${$t("检查指标格式")} ${i + 1} ${icon('go')}</button>
              `;
            }
            const two = c.points.slice(-2), latest = two.at(-1).value, delta = latest - two[0].value;
            return html`
              <button data-metric="${i}" aria-pressed="${String(i === current)}">
                <span>${c.title}</span>
                <b>${fmt(latest)}<em>${c.unit}</em></b>
                <small>${two.length > 1
                  ? html`
                    ${$t("较上期")} <span class="${delta > 0 ? 'ms-up' : delta < 0 ? 'ms-down' : ''}">${delta > 0 ? '+' : ''}${fmt(
                      delta,
                    )}${c.unit === '%' ? ' ' + $t("个百分点") : c.unit}</span>
                  `
                  : two[0].date}</small>
              </button>
            `;
          })}</div>
          ${selected ? graph(m, selected) : ''}
        </section>
      `;
    } catch {
      return html`
        <button class="ms-link" data-file="overview.json">${$t("指标文件无法解析")} · overview.json ${icon('go')}</button>
      `;
    }
  }

  async function folder(m, path, dir, selected, offset, apps) {
    const contents = await api(path + '/files?' + new URLSearchParams({ path: dir, offset }));
    const entries = contents.entries.filter((e) => !apps || e.type === 'directory' || /\.html?$/i.test(e.name));
    let preview = empty($t("选择文件查看内容"));
    if (!selected) selected = entries.find((e) => e.type !== 'directory' && /\.(md|html?)$/i.test(e.name))?.path || '';
    if (selected) {
      try {
        const f = await api(path + '/file?path=' + encodeURIComponent(selected));
        let attribution = '';
        if (apps) {
          const metadata = await api(path + '/file?path=overview.json').then((x) => JSON.parse(x.content)).catch(() => null);
          attribution = owners(m, metadata?.applications?.find?.((a) => a.path === selected));
        }
        if (/\.(md|markdown)$/i.test(selected) && typeof f.content === 'string') {
          await Promise.all([loadVendor('marked'), loadVendor('dompurify')]);
          const clean = window.DOMPurify.sanitize(window.marked.parse(f.content), {
            ALLOWED_TAGS: [
              'h1',
              'h2',
              'h3',
              'h4',
              'h5',
              'h6',
              'ul',
              'ol',
              'li',
              'blockquote',
              'p',
              'em',
              'del',
              'strong',
              'hr',
              'br',
              'pre',
              'code',
              'table',
              'thead',
              'tbody',
              'tr',
              'th',
              'td',
            ],
            ALLOWED_ATTR: [],
            ALLOW_DATA_ATTR: false,
          });
          f.htmlPreview =
            `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{color-scheme:light dark;margin:24px;font:14px/1.65 system-ui;overflow-wrap:anywhere}h1{font-size:22px}h2{font-size:18px}pre,blockquote{padding:12px;background:color-mix(in srgb, CanvasText 5%,Canvas);white-space:pre-wrap}table{border-collapse:collapse}th,td{border:1px solid GrayText;padding:5px}</style>${clean}`;
        }
        preview = f.htmlPreview
          ? html`
            ${attribution}<iframe title="${$t("报告预览")}" sandbox="" srcdoc="${f.htmlPreview}"></iframe>
          `
          : f.dataUrl
          ? html`
            <img alt="${selected}" src="${f.dataUrl}">
          `
          : html`
            <pre>${f.content ?? '该文件暂不支持预览'}</pre>
          `;
      } catch (e) {
        preview = empty(e.message);
      }
    }
    return html`
      <div class="ms-files">
        <aside>
          <div class="ms-file-head" title="${m.workspacePath}">${icon('folder')}${dir || $t("共享文件")}</div>
          <div>
            ${dir && (!apps || dir !== 'apps')
              ? html`
                <button data-dir="${dir.split('/').slice(0, -1).join('/')}">${icon('back')}${$t("上一级")}</button>
              `
              : ''} ${entries.map((e) =>
                e.type === 'directory'
                  ? html`
                    <button data-dir="${e.path}">${icon('folder')}<span>${e.name}</span></button>
                  `
                  : html`
                    <button data-file="${e.path}" title="${e.name}" aria-pressed="${String(e.path === selected)}">${icon(
                      'file',
                    )}<span>${filename(e.name)}</span></button>
                  `
              )} ${!entries.length ? empty($t("目录为空")) : ''} ${offset
              ? html`
                <button data-offset="0">${$t("回到首页")}</button>
              `
              : ''} ${contents.nextOffset != null
              ? html`
                <button data-offset="${contents.nextOffset}">${$t("下一页")}</button>
              `
              : ''}
          </div>
        </aside>
        <article><div class="ms-file-head" title="${selected}">${filename(selected) || $t("预览")}</div>${preview}</article>
      </div>
    `;
  }
  function person(m, a, brief = false) {
    const running = m.tasks.filter((t) => t.running.includes(a.id));
    return html`
      <div class="ms-person">
        ${avatar(a)}<div class="ms-grow">
          <div class="ms-line"><strong>${a.name}</strong>${a.id === m.coordinatorId
            ? html`
              <span class="ms-owner">${$t("负责人")}</span>
            `
            : ''}<small>${runtimeLabel(a.provider)}</small></div>
          <p class="${brief ? 'ms-short' : ''}">${a.duty || a.description}</p>
          ${a.id === m.actorId || running.length
            ? html`
              <span class="ms-live">${$t("执行中")}</span>
            `
            : a.available
            ? ''
            : $t("已停用")} ${!brief ? running.map((t) => taskRow(m, t)) : ''}
        </div>
      </div>
    `;
  }
  function record(m, e) {
    const user = e.kind === 'user', actor = member(m, e.actorId), task = m.tasks.find((t) => t.runId === e.runId);
    if (!user && e.kind !== 'decision' && e.kind !== 'error') {
      const text = e.content.replace(/^任务状态更新 · (\w+)$/, (_, s) => $t(status[s] || s));
      return html`
        <div class="ms-log">
          ${icon(task ? 'tasks' : 'clock')} ${actor?.name} ${text} ${task
            ? html`
              <button class="ms-link" data-open-run="${task.runId}"><span>${e.content.startsWith('创建任务')
                ? $t("查看任务")
                : task.title}</span>${icon('go')}</button>
            `
            : ''}<small>${when(e.at)}</small>
        </div>
      `;
    }
    const who = user ? { name: $t("你"), user: true } : actor || { name: 'Baton' };
    return html`
      <div class="ms-message" data-kind="${e.kind}">
        ${avatar(who)}<div class="ms-grow">
          <div class="ms-line"><strong>${who.name}</strong><small>${when(e.at)}</small></div>
          <div class="ms-text">${e.content}</div>${e.documentPath ? fileLink(e.documentPath) : ''}
        </div>
      </div>
    `;
  }
  const composer = () =>
    html`
      <form data-instruction>
        <textarea name="content" rows="2" required maxlength="16000" placeholder="${$t(
          "补充目标、提供数据来源或要求调整分工…",
        )}"></textarea>
        <div class="ms-line">
          <input hidden name="document" type="file" accept=".json, .md, .txt, .csv">
          <button type="button" data-attach title="${$t("添加资料")}" aria-label="${$t("添加资料")}">${icon('clip')}</button>
          <button type="button" data-detach hidden><span></span>${icon('close')}</button>
          <small>⌘ ↵</small><button class="primary-button compact">${icon('send')}${$t("发送")}</button>
        </div>
      </form>
    `;
  function timeline(m) {
    return html`
      <div class="ms-chat ${m.phase === 'running' ? 'ms-live-decision' : ''}">
        <div class="ms-scroll"><div>${m.events.map((e) => record(m, e))}</div></div>
        ${m.status === 'active' ? composer() : empty(phase(m))}
      </div>
    `;
  }
  async function body(m, tab, dir, file, offset) {
    const path = base + '/' + encodeURIComponent(m.id);
    const tasks = m.tasks.slice().reverse();
    const team = [...m.members].sort((a, b) => Number(b.id === m.coordinatorId) - Number(a.id === m.coordinatorId));
    if (tab === '任务') {
      return html`
        <div class="ms-list">${tasks.length
          ? tasks.map((t) => taskRow(m, t))
          : empty($t("团队派工后，任务会同时出现在这里和任务中心。"))}</div>
      `;
    }
    if (tab === '分工') {
      return html`
        <div class="ms-list">${team.map((a) => person(m, a))}</div>
      `;
    }
    if (tab === '协作') return timeline(m);
    if (tab === '文件' || tab === '应用') {
      if (tab === '应用' && !(await api(path + '/files')).entries.some((e) => e.name === 'apps' && e.type === 'directory')) {
        return empty(html`
          ${icon('file')}${$t("暂无应用")}<small>${$t(
            "可请团队将独立的 HTML 报告保存到共享目录 apps/ 下。",
          )}</small><button class="ms-link" data-tab="协作">${$t("前往协作")} ${icon('right')}</button>
        `);
      }
      return folder(m, path, dir, file, offset, tab === '应用');
    }
    const listing = await api(path + '/files').catch((error) => ({ error, entries: [] }));
    const board = listing.error ? empty(listing.error.message) : await dashboard(m, path, listing);
    const recent = listing.entries.filter((e) => e.type !== 'directory' && e.name !== 'overview.json').sort((a, b) =>
      String(b.modifiedAt).localeCompare(String(a.modifiedAt))
    ).slice(0, 5);
    const event = m.events.findLast((e) => e.kind === 'decision');
    const lead = member(m, event?.actorId || m.actorId || m.coordinatorId) || team[0];
    const active = m.status === 'active', working = active && ['queued', 'running'].includes(m.phase);
    return html`
      <div class="ms-overview">
        <div class="ms-content">
          ${board}
          <section class="ms-update">
            <div class="ms-line">
              <h3>${$t("最新进展")}</h3>
              <button class="ms-link" data-tab="协作">${$t("全部记录")}${icon('right')}</button>
            </div>
            ${working
              ? html`
                <div class="ms-live" role="status">${m.actorId
                  ? name(m, m.actorId) + ' · ' + (m.coordinatorId ? $t("正在跟进") : $t("正在分析目标与分工"))
                  : $t("等待员工开始跟进")}<time data-start="${m.events.findLast((e) => e.kind === 'start')?.at ||
                  m.updatedAt}"></time></div>
              `
              : ''} ${m.summary
              ? html`
                <div class="ms-message">
                  ${avatar(lead)}<div class="ms-grow">
                    <div class="ms-line"><strong>${lead.name}</strong><small>${when(event?.at)}</small></div>
                    <div class="ms-text">${m.summary}</div>
                  </div>
                </div>
              `
              : html`
                <div class="ms-brief">
                  <div class="ms-line">${icon('target')}<strong>${$t("目标")}</strong><small>${when(m.events[0]?.at)}</small></div>
                  <div class="ms-text">${m.objective}</div>
                </div>
              `} ${active
              ? html`
                <button class="ms-reply" data-tab="协作" data-reply>${icon('chat')}${$t("回复团队或补充资料…")}${icon('clip')}</button>
              `
              : ''}
          </section>
        </div>
        <aside class="ms-rail">
          ${m.nextAt && active
            ? html`
              <div class="ms-log">${icon('clock')}${$t("下次跟进")} ${when(m.nextAt)}</div>
            `
            : ''} ${tasks.length
            ? html`
              <section>
                <div class="ms-line">
                  <h3>${$t("相关任务")} <small>${tasks.length}</small></h3>
                  <button class="ms-link" data-tab="任务">${$t("全部")}${icon('right')}</button>
                </div>
                ${tasks.slice(0, 3).map((t) => taskRow(m, t))}
              </section>
            `
            : ''}
          <section>
            <div class="ms-line">
              <h3>${$t("参与成员")} <small>${team.length}</small></h3>
              <button class="ms-link" data-tab="分工">${$t("分工")}${icon('right')}</button>
            </div>${team.map((a) => person(m, a, true))}
          </section>
          <section>
            <div class="ms-line">
              <h3>${$t("共享文件")}</h3>
              <button class="ms-link" data-tab="文件">${$t("查看")}${icon('right')}</button>
            </div>
            <div class="ms-recent">${recent.map((e) => fileLink(e.path))}</div>
            <details class="ms-path"><summary>${icon('folder')}${$t("工作目录")}</summary>${m.workspacePath}</details>
          </section>
        </aside>
      </div>
    `;
  }
  function detail(m, panel) {
    const active = m.status === 'active';
    const buttons = (op, k, label) =>
      html`
        <button title="${label}" aria-label="${label}" data-op="${op}">${icon(k)}</button>
      `;
    return html`
      <header class="ms-header">
        <button data-back title="${$t("全部目标")}" aria-label="${$t("全部目标")}">${icon('back')}</button>
        <details class="ms-grow">
          <summary title="${$t("查看完整目标")}"><strong>${title(m)}</strong>${icon('right')}</summary>
          <div class="ms-text">${m.objective}</div>
        </details>
        ${phase(m)}<div class="ms-controls">
          <button data-refresh title="${$t("刷新")}" aria-label="${$t("刷新")}">${icon('refresh')}</button>
          ${active ? buttons('pause', 'pause', $t("暂停")) : ''}${m.status !== 'ended'
            ? buttons('end', 'end', $t("结束"))
            : ''} ${m.status === 'paused'
            ? html`
              <button class="primary-button compact" data-op="resume">${icon('play')}${$t("继续")}</button>
            `
            : active && !['running', 'queued'].includes(m.phase)
            ? html`
              <button class="small-button" data-op="wake">${m.error ? $t("重试") : $t("立即跟进")}</button>
            `
            : ''}
        </div>
      </header>
      <nav class="ms-tabs">${tabs.map((t) =>
        html`
          <button data-tab="${t}" aria-pressed="${String(t === tab)}">${$t(t)} ${t === '任务' && m.tasks.length
            ? html`
              <small>${m.tasks.length}</small>
            `
            : ''}</button>
        `
      )}</nav>
      ${m.error
        ? html`
          <div class="ms-error" role="status">${m.error}<button data-open-runtime-settings>${$t("运行时设置")}${icon('go')}</button></div>
        `
        : ''}
      <div class="ms-panel">${panel}</div>
    `;
  }

  async function creation() {
    const [refs, { profiles }, { agents }] = await Promise.all([
      api('/api/catalog-references'),
      api('/api/settings/runtime-profiles'),
      api('/api/agents'),
    ]);
    const people = agents.filter((a) => a.status === 'active'), teams = refs.teams.filter((t) => t.status === 'active');
    function pick(a, team = false) {
      const id = a.runtime?.provider, p = profiles.find((p) => p.provider === id);
      return html`
        <label class="ms-pick">${team ? icon('folder') : avatar(a)}<span class="ms-grow"><strong>${a.name}</strong>
          <small>${team ? a.memberAgentIds.length + ' ' + $t("名成员") : runtimeLabel(id)} ${!team && p && !p.enabled
            ? html`
              <span class="ms-down">${p.installed ? $t("已停用") : $t("未安装")}</span>
            `
            : ''}</small></span>
        <input type="checkbox" name="${team ? 'teamIds' : 'memberAgentIds'}" value="${a.id}"></label>
    `;
  }
  return html`
    <form data-new>
      <h2>${$t("新建长期目标")}</h2>
      <label>${$t("你想持续实现什么？")}<textarea name="objective" rows="5" required maxlength="16000" placeholder="${$t(
        "例如，提高首页推荐位的点击率，同时关注有效观看时长。",
      )}"></textarea></label>
      <div class="ms-line">
        <h3>${$t("选择参与者")} <small data-picked></small></h3><label class="ms-search">${icon('search')}<input
          type="search"
          data-filter
          placeholder="${$t("搜索团队或员工")}"
          aria-label="${$t("搜索团队或员工")}"
        ></label>
      </div>
      <small>${$t("团队和员工可以混选。创建后由员工自主分工并按需派工，会使用模型额度。")}</small>
      <div class="ms-picks">${teams.map((a) => pick(a, true))}${people.map((a) => pick(a))}</div>
      <small data-none hidden>${$t("没有匹配的参与者")}</small>
      <footer class="ms-line">
        <button class="small-button" type="button" data-back>${$t("取消")}</button>
        <button class="primary-button compact">${$t("创建并启动")}</button>
      </footer>
    </form>
  `;
}
async function directory() {
  const list = await api(base + '?' + new URLSearchParams({ page, search }));
  return html`
    <div class="ms-list">
      <form data-find class="ms-line">
        <label class="ms-search">${icon('search')}<input
          type="search"
          name="search"
          placeholder="${$t("搜索长期目标")}"
          aria-label="${$t("搜索长期目标")}"
          value="${search}"
        ></label><small>${list.total}</small>
      </form>
      ${list.total
        ? list.missions.map((m) =>
          html`
            <button class="ms-row" data-id="${m.id}">
              ${icon('target')}<span class="ms-grow"><strong>${title(m)}</strong><small>${m.error || m.summary ||
                m.objective}</small></span>${phase(m)}<small
              >${when(m.updatedAt)}</small>${icon('right')}
            </button>
          `
        )
        : empty(
          search ? $t("没有匹配的目标") : html`
            ${icon('target')}<strong>${$t("交给团队一个长期目标")}</strong><small>${$t(
              "告诉团队你想改善什么。员工会自行分工、跟踪数据并在需要时创建任务。",
            )}</small><button data-create class="primary-button compact">${$t("新建长期目标")}</button>
          `,
        )}
      <div class="ms-line">
        ${page > 1
          ? html`
            <button class="small-button" data-page="${page - 1}">${$t("上一页")}</button>
          `
          : ''} ${list.hasMore
          ? html`
            <button class="small-button" data-page="${page + 1}">${$t("下一页")}</button>
          `
          : ''}
      </div>
    </div>
  `;
}
function elapsed() {
  const timer = root?.querySelector('[data-start]');
  if (!timer) return;
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(timer.dataset.start)) / 1000));
  timer.textContent = [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':');
}
let root,
  route,
  go,
  interval,
  clock,
  revision = 0,
  tab,
  dir,
  file,
  offset,
  page = 1,
  search = '',
  busy = false,
  loading = false,
  last = '',
  metric = 0;
const drafts = new Map();
function reset(next = '概览') {
  tab = next;
  dir = tab === '应用' ? 'apps' : '';
  file = '';
  offset = 0;
  last = '';
}
function error(message) {
  const box = root?.querySelector('[role=alert]');
  if (box) box.textContent = message;
}
async function refresh(quiet = false) {
  if (
    quiet &&
    (loading || busy || document.hidden || route === 'new' || ['文件', '应用'].includes(tab) ||
      root.querySelector('details[open],input:focus,.ms-point:focus'))
  ) return;
  const seq = ++revision;
  loading = true;
  try {
    let content;
    if (route === 'new') content = await creation();
    else if (!route) content = await directory();
    else {
      const { mission: m } = await api(base + '/' + encodeURIComponent(route));
      if (seq !== revision) return;
      let panel;
      try {
        panel = await body(m, tab, dir, file, offset);
      } catch (e) {
        panel = empty(e.message);
      }
      content = detail(m, panel);
    }
    if (seq !== revision || quiet && root.querySelector('details[open],input:focus,.ms-point:focus')) return;
    const value = String(content);
    if (!quiet || last !== value) {
      const main = root.querySelector('main'), scroller = main.querySelector('.ms-scroll'), prev = main.querySelector('.ms-panel');
      const top = prev?.scrollTop || 0, scroll = scroller?.scrollTop || 0;
      const pinned = !scroller || scroller.scrollHeight - scroll - scroller.clientHeight < 50;
      const form = quiet && main.querySelector('[data-instruction]');

      const replacement = document.createElement('main');
      setHtml(replacement, content);
      if (form && replacement.querySelector('[data-instruction]')) {
        // Keep the active composer (including IME state and the local File object) mounted during polling.
        for (const selector of ['.ms-header', '.ms-tabs', '.ms-scroll']) {
          main.querySelector(selector).replaceWith(replacement.querySelector(selector));
        }
        main.querySelector('.ms-chat').className = replacement.querySelector('.ms-chat').className;
        main.querySelector('.ms-error')?.remove();
        const warning = replacement.querySelector('.ms-error');
        if (warning) main.querySelector('.ms-panel').before(warning);
      } else {
        main.replaceWith(replacement);
        const input = replacement.querySelector('[data-instruction] textarea');
        if (input) input.value = drafts.get(route) || '';
      }
      last = value;
      const chat = root.querySelector('.ms-scroll');
      if (chat) chat.scrollTop = pinned || !quiet ? chat.scrollHeight : scroll;
      const panel = root.querySelector('.ms-panel');
      if (panel && quiet) panel.scrollTop = top;
    }
    elapsed();
    if (!quiet) error('');
  } catch (e) {
    if (seq === revision) error(e.message);
  } finally {
    if (seq === revision) loading = false;
  }
}

async function send(data) {
  const id = route;
  if (busy) return;
  if (
    data.action === 'message' && root.querySelector('.ms-live-decision') &&
    !await confirmDialog({
      title: $t("更新指令"),
      message: $t("发送后将中止当前跟进，团队会按新消息重新分析。已派发任务不受影响。"),
      confirmLabel: $t("发送"),
    })
  ) return;
  if (
    data.action === 'end' &&
    !await confirmDialog({
      title: $t("结束长期目标"),
      message: $t("结束后不会再跟进此目标，已派出的任务继续独立运行。确认结束？"),
      confirmLabel: $t("结束"),
      danger: true,
    })
  ) return;
  if (id !== route) return;
  revision++;
  loading = false;
  busy = true;
  try {
    const { mission } = await api(id === 'new' ? base : base + '/' + encodeURIComponent(id), {
      method: id === 'new' ? 'POST' : 'PUT',
      body: JSON.stringify(data),
    });
    if (data.action === 'message' && drafts.get(id) === data.content) drafts.delete(id);
    if (route !== id) return;
    if (id === 'new') {
      page = 1;
      search = '';
      go(mission.id);
    } else await refresh();
  } catch (e) {
    if (id === route) error(e.message);
  } finally {
    busy = false;
  }
}
function click(e) {
  if (!e.target.closest('details')) root?.querySelector('.ms-header details')?.removeAttribute('open');
  const button = e.target.closest('button');
  if (!button) return;
  const d = button.dataset;
  if ('create' in d) return go('new');
  if ('attach' in d) return root.querySelector('[name=document]').click();
  if ('detach' in d) {
    root.querySelector('[name=document]').value = '';
    button.hidden = true;
    return;
  }
  if ('back' in d) return go(null);
  if (d.id) return go(d.id);
  if (d.op) return send({ action: d.op });
  if ('metric' in d) {
    metric = Number(d.metric);
    const panel = root.querySelector('.ms-panel'), y = panel.scrollTop, left = button.parentElement.scrollLeft;
    return refresh().then(() => {
      const selected = root?.querySelector('[data-metric][aria-pressed=true]');
      if (!selected) return;
      selected.parentElement.scrollLeft = left;
      selected.focus({ preventScroll: true });
      selected.closest('.ms-panel').scrollTop = y;
    });
  } else if (d.tab) reset(d.tab);
  else if ('dir' in d) {
    dir = d.dir;
    file = '';
    offset = 0;
  } else if (d.file) {
    if (tab !== '应用' && tab !== '文件') reset('文件');
    file = d.file;
    dir = file.split('/').slice(0, -1).join('/');
  } else if (d.offset) offset = Number(d.offset);
  else if (d.page) page = Number(d.page);
  else if (!('refresh' in d)) return;
  void refresh().then(() => {
    if ('reply' in d) root?.querySelector('[data-instruction] textarea')?.focus();
  });
}
async function submit(e) {
  e.preventDefault();
  const data = new FormData(e.target);
  if (e.target.hasAttribute('data-find')) {
    page = 1;
    search = data.get('search');
    return refresh();
  }
  if (route !== 'new') {
    const id = route, f = data.get('document'), message = { action: 'message', content: data.get('content') };
    if (f?.name) {
      if (f.size > 128 * 1024) return error('资料超过 128 KiB，请将大文件直接放入共享目录');
      try {
        message.document = { name: f.name, text: new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer()) };
      } catch {
        return error('请使用 UTF-8 文本');
      }
    }
    if (id === route) return send(message);
    return;
  }
  const teamIds = data.getAll('teamIds'), memberAgentIds = data.getAll('memberAgentIds');
  if (!teamIds.length && !memberAgentIds.length) return error($t("请至少选择一个团队或一名员工"));
  return send({ objective: data.get('objective'), teamIds, memberAgentIds });
}
export const missionUI = {
  mount(id, navigate) {
    if (root && route === id) return;
    this.unmount();
    go = navigate;
    route = id;
    metric = 0;
    reset();
    root = document.querySelector('#missions-root');
    setHtml(
      root,
      html`
        <div role="alert"></div><main>${$t("正在读取…")}</main>
      `,
    );
    document.querySelector('#mission-add').hidden = Boolean(id);
    document.querySelector('#mission-add').onclick = () => go('new');
    root.onclick = click;
    root.onsubmit = submit;
    root.onkeydown = (e) => {
      if (e.key === 'Escape') root.querySelector('.ms-header details')?.removeAttribute('open');
      if (e.target.matches('[data-filter]') && e.key === 'Enter') e.preventDefault();
      if (!e.isComposing && e.key === 'Enter' && e.metaKey && e.target.name === 'content') {
        e.preventDefault();
        e.target.form.requestSubmit();
      }
    };
    root.oninput = ({ target }) => {
      if (target.name === 'content') drafts.set(route, target.value);
      if (target.name === 'document') {
        const b = root.querySelector('[data-detach]');
        b.hidden = !target.files.length;
        b.querySelector('span').textContent = target.files[0]?.name || '';
      }
      if (target.matches('[data-filter]')) {
        for (const row of root.querySelectorAll('.ms-pick')) {
          row.hidden = !row.textContent.toLowerCase().includes(target.value.toLowerCase().trim());
        }
        root.querySelector('[data-none]').hidden = !!root.querySelector('.ms-pick:not([hidden])');
      }
      if (target.type === 'checkbox') root.querySelector('[data-picked]').textContent = root.querySelectorAll('input:checked').length;
    };
    interval = setInterval(() => refresh(true), 5000);
    clock = setInterval(elapsed, 1000);
    void refresh();
  },
  unmount() {
    clearInterval(clock);
    clearInterval(interval);
    root = null;
    route = undefined;
    revision++;
    loading = false;
  },
};

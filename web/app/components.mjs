// Shared DOM selectors, vendor loading, status marks and pagination.
import { $t } from "../../client/i18n.mjs";
import { createToast } from "../toast.mjs";
import { paginationMarkup } from "../pagination.mjs";
import { STATUS_TEXT as statusText } from "/client/console-projections.mjs";

const vendorLoads = new Map();

function loadVendor(name) {
  if (!vendorLoads.has(name)) vendorLoads.set(name, new Promise((resolve, reject) => {
    const script = document.createElement("script"); script.src = `/vendor/${name}.js`; script.async = true;
    script.onload = resolve; script.onerror = () => { script.remove(); vendorLoads.delete(name); reject(new Error($t("展示组件加载失败，请刷新重试"))); };
    document.head.append(script);
  }));
  return vendorLoads.get(name);
}

const $ = (selector) => document.querySelector(selector);
const toast = createToast($('#toast'));
const $$ = (selector) => [...document.querySelectorAll(selector)];
const esc = (value = "") => String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));
const statusTone = status => ({ running:'running', planning:'planning', review:'planning', awaiting_human:'attention', awaiting_acceptance:'attention', blocked:'failed', failed:'failed', done:'done',
  completed:'done' })[status] || 'neutral';
const statusShape = status => {
  const shapes = {
    running:'<path d="M14 8a6 6 0 1 1-6-6"/><path d="M8 2a6 6 0 0 1 6 6" stroke-dasharray="2 2"/>',
    planning:'<path d="m8 2 6 6-6 6-6-6z"/>',
    awaiting_human:'<circle cx="8" cy="8" r="6"/><path d="M6.5 6a1.5 1.5 0 0 1 3 .4c0 1-1.5 1.1-1.5 2.3M8 10.8v.2"/>',
    awaiting_acceptance:'<rect x="4" y="2.5" width="8" height="11" rx="1"/><path d="m6 8 1.5 1.5L10 6.5"/>',
    failed:'<circle cx="8" cy="8" r="6"/><path d="m6 6 4 4m0-4-4 4"/>',
    blocked:'<path d="m8 2 6 11H2zM8 6v3m0 1.5v.5"/>',
    paused:'<circle cx="8" cy="8" r="6"/><path d="M6.5 5.5v5m3-5v5"/>',
    done:'<circle cx="8" cy="8" r="6"/><path d="m5 8 2 2 4-4"/>',
    cancelled:'<circle cx="8" cy="8" r="6"/><path d="M5 8h6"/>',
    backlog:'<circle cx="8" cy="8" r="6" stroke-dasharray="2 2"/>',
  };
  const key = status === 'completed' ? 'done' : status === 'review' ? 'planning' : status;
  return (`<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"` +
    ` stroke-linejoin="round" aria-hidden="true">${shapes[key] || shapes.backlog}</svg>`);
};
const pill = (status, label) =>
  `<span class="status-pill" data-status-tone="${statusTone(status)}"><span aria-hidden="true">${statusShape(status)}</span>${esc(label || statusText[status] || status)}</span>`;
const roleColor = (agent) => `color-${agent?.color || "system"}`;
/** Avatar glyph: one character (Han or uppercase Latin) so every avatar size stays legible. */
const initialsOf = (agent) => (Array.from(agent?.name || agent?.initials || "?")[0] || "?").toLocaleUpperCase();
const workspaceSummary = (task = {}) => task.workspaceKind === "managed" ? $t("系统受管目录") : $t("既有工作目录");

// Frozen user requirements remain visible at human confirmation.
function acceptanceCriteriaMarkup(acceptance) {
  const standards = acceptance.criteria.length ? `<ul>${acceptance.criteria.map((criterion) => `<li>${esc(criterion)}</li>`).join("")}</ul>` : `<p>${$t("此任务没有单独记录验收标准。")}</p>`;
  return standards;
}

/** Show the active view's item count beside the titlebar title (Graphite frame). */
function renderTitleCount() {
  const count = $(".view.active")?.dataset?.titleCount, node = $("#topbar-count");
  if (!node) return;
  node.textContent = count ?? "";
  node.hidden = count === undefined || count === "";
}
/** Record a view's item count; modules may also set data-title-count on their view directly. */
function setTitleCount(view, count) {
  const host = $(`#${view}-view`);
  if (host) host.dataset.titleCount = Number.isFinite(count) ? String(count) : "";
}

/* Shared action menus keep secondary actions reachable without widening rows. */
function actionMenu(content, label) {
  return content ? `<details class="action-menu"><summary aria-label="${esc(label)}" title="${esc(label)}">⋯</summary><div class="action-menu-list" role="menu">${content}</div></details>` : '';
}

function renderListPager(key, page) {
  const grid = $(`#${key}-grid`);
  let pager = grid?.nextElementSibling;
  if (!pager?.matches(`[data-list-pager="${key}"]`)) {
    pager = document.createElement("div"); pager.dataset.listPager = key; grid.after(pager);
  }
  pager.innerHTML = paginationMarkup(page, key);
}

export { loadVendor, $, toast, $$, esc, statusTone, statusShape, pill, roleColor, initialsOf, workspaceSummary, acceptanceCriteriaMarkup, renderTitleCount, setTitleCount, actionMenu,
  renderListPager };

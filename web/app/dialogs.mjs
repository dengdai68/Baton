import { html, setHtml } from "../html.mjs";
// Modal focus, dismissal, confirmation and form validation.
import { $t } from "/client/i18n.mjs";
import { disposeWorkflowGraphs } from "../workflow-graphs.mjs";
import { closeFloatingLists } from "../floating-list.mjs";
import { $ } from "./components.mjs";
import { session } from "./state.mjs";

/* ---------- 反馈 ---------- */
/** Show the dialog and retain the invoking control for focus restoration. */
function openModal(content, {drawer = false} = {}) {
  const backdrop = $("#modal-backdrop");
  if (!backdrop.open || !backdrop.contains(document.activeElement)) modalReturnFocus = document.activeElement;
  session.modalCancel?.(); session.modalCancel = null;
  disposeWorkflowGraphs("details");
  closeFloatingLists($("#modal-content"));
  $("#modal-content").closest(".modal")?.classList.remove("workflow-detail-modal", "workflow-editor-modal", "team-config-modal", "role-config-modal", "catalog-detail-modal", "employee-config-modal", "employee-detail-modal",
    "extension-detail-modal", "task-create-modal", "automation-create-modal", "confirm-dialog", "detail-drawer", "command-dialog");
  setHtml($("#modal-content"), content);
  // Shared semantic grouping; Web keeps display:contents, desktop bounds body scrolling.
  const host = $("#modal-content"), container = host.querySelector(":scope > form") || host;
  $("#modal-backdrop").classList.toggle('form-modal-open',Boolean(host.querySelector('form')));
  const actions = container.querySelector(":scope > .form-actions");
  if (actions) {
    const body = document.createElement("div");
    body.className = "modal-scroll";
    const children = [...container.children].filter((child) => child !== actions && (container !== host || !child.matches("h2, .modal-intro")));
    children.forEach((child) => body.append(child));
    container.insertBefore(body, actions);
  }
  const title = host.querySelector('h2, .employee-profile-identity h3');
  if (title) { title.id = 'shared-modal-title'; backdrop.setAttribute('aria-labelledby', title.id); }
  else { backdrop.removeAttribute('aria-labelledby'); backdrop.setAttribute('aria-label', $t("详情")); }
  const formOpen = backdrop.classList.contains('form-modal-open');
  $("#modal-close").title = formOpen && !drawer ? $t("关闭") : $t("关闭（Esc）");
  $("#modal-backdrop").classList.add("open");
  // Drawers keep the directory interactive; centered dialogs retain modal focus.
  if (backdrop.open) backdrop.close();
  if (drawer) {
    host.closest('.modal').classList.add('detail-drawer');
    backdrop.show();
  } else backdrop.showModal();
  document.body.classList.toggle('modal-open', !drawer);
  $("#modal-backdrop").setAttribute("aria-hidden", "false");
  $("#modal-backdrop").scrollTop = 0;
  $("#modal-content").closest(".modal").scrollTop = 0;
  $("#modal-content").querySelector("input, textarea, select, button:not(.modal-close)")?.focus();
}
/** Release dialog content, settle its cancellation callback and restore focus. */
function closeModal() {
  if (session.resetRequestActive) return;
  disposeWorkflowGraphs("details");
  closeFloatingLists($("#modal-content"));
  $("#modal-content").closest(".modal")?.classList.remove("workflow-detail-modal", "workflow-editor-modal", "team-config-modal", "role-config-modal", "catalog-detail-modal", "employee-config-modal", "employee-detail-modal",
    "extension-detail-modal", "task-create-modal", "automation-create-modal", "confirm-dialog", "detail-drawer", "command-dialog");
  $("#modal-backdrop").classList.remove("open");
  $("#modal-backdrop").classList.remove('form-modal-open');
  $("#modal-backdrop").setAttribute("aria-hidden", "true");
  $("#modal-content").replaceChildren();
  $("#modal-backdrop").close();
  document.body.classList.remove('modal-open');
  let target = modalReturnFocus;
  if (target && !target.isConnected) {
    for (const attribute of ['data-agent-detail', 'data-extension-detail', 'data-edit-role']) {
      const id = target.getAttribute(attribute);
      if (id) { target = document.querySelector(`[${attribute}="${CSS.escape(id)}"]`); break; }
    }
  }
  modalReturnFocus = null;
  if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true });
  else document.querySelector('.nav-item.active')?.focus({ preventScroll: true });
  const cancel = session.modalCancel; session.modalCancel = null;
  cancel?.();
}
// Promise-style in-app confirmation; short content only, no scrolling body.
// Escape, backdrop click and the close button all resolve as cancelled.
let modalReturnFocus = null;
/** Decide whether the active modal supports dismissal outside its contents. */
function modalAllowsLightDismiss() {
  const backdrop = $("#modal-backdrop");
  return !backdrop.classList.contains('form-modal-open') || Boolean(backdrop.querySelector('.detail-drawer'));
}
/** Resolve the confirmation once when the dialog closes or a button is pressed. */
function confirmDialog({ title, message, confirmLabel = $t("确认"), danger = false }) {
  return new Promise((resolve) => {
    openModal(html`<h2>${title}</h2><p class="modal-intro confirm-dialog-message">${message}</p><div class="confirm-dialog-actions"><button class="ghost-button" type="button"
      data-confirm-dialog-cancel>${$t("取消")}</button><button class="${danger ? "danger-button danger-solid" : "primary-button"}" type="button" data-confirm-dialog-accept>${
      confirmLabel}</button></div>`);
    $("#modal-content").closest(".modal")?.classList.add("confirm-dialog");
    let settled = false;
    const finish = (accepted) => {
      if (settled) return;
      settled = true;
      session.modalCancel = null;
      resolve(accepted);
    };
    session.modalCancel = () => finish(false);
    $("#modal-content").querySelector("[data-confirm-dialog-cancel]").addEventListener("click", () => { finish(false); closeModal(); });
    $("#modal-content").querySelector("[data-confirm-dialog-accept]").addEventListener("click", () => { finish(true); closeModal(); });
  });
}
/** Remove the inline error for a single input. */
function clearInvalidField(input) {
  const field = input.closest(".form-field");
  if (!field) return;
  field.classList.remove("invalid");
  const error = field.querySelector(".field-error");
  if (error) error.textContent = "";
}
/** Mark the field and clear its message when the operator edits it. */
function setInvalid(input, message) {
  const field = input.closest(".form-field");
  if (!field) return;
  field.classList.add("invalid");
  const error = field.querySelector(".field-error");
  if (error) error.textContent = message;
  field.scrollIntoView?.({ block: "nearest" });
  const events = input.matches("input, textarea") ? ["input", "change"] : ["change"];
  const clear = () => {
    for (const eventName of events) input.removeEventListener(eventName, clear);
    clearInvalidField(input);
  };
  for (const eventName of events) input.addEventListener(eventName, clear);
}
/** Reset all field errors before validating a form. */
function clearInvalid(form) {
  form.querySelectorAll(".form-field.invalid").forEach((field) => {
    field.classList.remove("invalid");
    const error = field.querySelector(".field-error");
    if (error) error.textContent = "";
  });
}

export { openModal, closeModal, modalAllowsLightDismiss, confirmDialog, clearInvalidField, setInvalid, clearInvalid };

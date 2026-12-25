// Only instances registered here can carry markup across a DOM write boundary.
const markup = new WeakMap();
// The prototype deliberately has no constructor. Identity in the map is the brand.
const safePrototype = Object.freeze(Object.assign(Object.create(null), {
  /** Serialize a fragment for comparison or fixture inspection. */
  toString() { return markup.get(this); },
  /** Let byte-budgeted renderer caches measure the serialized content. */
  toJSON() { return markup.get(this); },
}));

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Compose nested fragments and escape every other value as text or quoted attribute data. */
function interpolation(value) {
  if (markup.has(value)) return markup.get(value);
  if (Array.isArray(value)) return value.map(interpolation).join("");
  if (value == null || value === false) return "";
  return String(value).replace(/[&<>"']/g, character => entities[character]);
}

/** Build a fragment from literal markup and individually escaped interpolations. */
export function html(parts, ...values) {
  if (!Object.isFrozen(parts) || !Array.isArray(parts.raw) || !Object.isFrozen(parts.raw)) throw new TypeError("Expected an HTML template literal");
  let result = parts[0];
  for (let index = 0; index < values.length; index++) result += interpolation(values[index]) + parts[index + 1];
  return fragment(result);
}

/** Hide the constructor so a fragment's prototype cannot manufacture trusted values. */
function fragment(value) {
  const result = Object.create(safePrototype);
  markup.set(result, value);
  return Object.freeze(result);
}

/** Only the result of the local DOMPurify sanitizer may enter here. */
export const trustedHtml = Object.freeze({
  fromSanitized(value) { return fragment(String(value)); },
});

/** Require the exact branded object at the last step before parsing. */
function serialized(value) {
  if (!markup.has(value)) throw new TypeError("Expected SafeHtml");
  return markup.get(value);
}

/** Replace the children of a renderer element with checked markup. */
export function setHtml(element, safe) { element.innerHTML = serialized(safe); }

/** Insert checked markup next to an existing renderer element. */
export function insertHtml(element, position, safe) { element.insertAdjacentHTML(position, serialized(safe)); }

/** Allow navigation schemes and relative paths, plus PNG data only at image sinks. */
export function safeUrl(value, { image = false } = {}) {
  if (typeof value !== "string") return "";
  const url = value.trim();
  if (!url || /[\u0000-\u001f\u007f]/.test(url)) return "";
  if (image && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/i.test(url)) return url;
  try {
    return ["http:", "https:", "blob:"].includes(new URL(url, "https://renderer.invalid/").protocol) ? url : "";
  } catch { return ""; }
}

/** Interleave a translated sentence's numbered placeholders with safe nested elements. */
export function htmlSlots(sentence, ...values) {
  return html`${sentence.split(/(\{\d+\})/).map(part => /^\{\d+\}$/.test(part) ? values[Number(part.slice(1, -1))] : part)}`;
}

/** Keep identity colors within the renderer's palette when appending a CSS class. */
export function identityColor(value, fallback = "system") {
  return ["blue", "green", "violet", "cyan", "amber", "orange", "system"].includes(value) ? value : fallback;
}

/** Reserve space inside a region while its first response is pending. */
export function skeleton(label, rows = 4) {
  return html`<div class="region-skeleton" role="status" aria-label="${label}" aria-busy="true">${Array.from({length:rows}, () =>
    html`<div><span class="skeleton"></span><span class="skeleton"></span></div>`)}
  </div>`;
}

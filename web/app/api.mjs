// Authenticated renderer requests and translated response errors.
import { $t, $tm } from "/client/i18n.mjs";
import { session } from "./state.mjs";

/* ---------- API ---------- */
/** Read authenticated JSON and handle expired sessions and translated errors. */
const pendingReads = new Map();
async function api(path, options = {}) {
  // Only coalesce identical page reads. Never share a request across a write or live event.
  if (!options.pageRead || options.method) return request(path,options);
  const key = JSON.stringify([session.dataVersion,session.taskVersion,session.chatVersion,path]);
  if (!pendingReads.has(key)) pendingReads.set(key,request(path,{}).finally(()=>pendingReads.delete(key)));
  return pendingReads.get(key);
}
async function request(path, options) {
  const response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
  if (response.status === 401) { if (!session.resetRequestActive) location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`); throw new Error($t("登录已失效，请重新登录")); }
  const body = await response.json();
  // Server texts are translated once here, so every toast and composed message inherits it.
  if (!response.ok) throw new Error($tm(body.error) || $t("请求失败"));
  if (options.method && options.method !== 'GET') {
    if (path.startsWith('/api/communications')) session.chatVersion++;
    else session.dataVersion++;
  }
  return body;
}

export { api };

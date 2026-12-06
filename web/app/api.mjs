// Authenticated renderer requests and translated response errors.
import { $t, $tm } from "/client/i18n.mjs";
import { session } from "./state.mjs";

/* ---------- API ---------- */
/** Read authenticated JSON and handle expired sessions and translated errors. */
async function api(path, options = {}) {
  const response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
  if (response.status === 401) { if (!session.resetRequestActive) location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`); throw new Error($t("登录已失效，请重新登录")); }
  const body = await response.json();
  // Server texts are translated once here, so every toast and composed message inherits it.
  if (!response.ok) throw new Error($tm(body.error) || $t("请求失败"));
  return body;
}

export { api };

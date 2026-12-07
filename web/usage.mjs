import { html } from "./html.mjs";
import {$t} from '../client/i18n.mjs';
import {compactTaskUsage,usageSummary} from '../client/usage.mjs';

export function taskUsageMarkup(report) {
  return html`<div><dt>${$t("Token 用量")}</dt><dd title="${usageSummary(report?.totals)}">${compactTaskUsage(report?.totals)}</dd></div>`;
}

import test from "node:test";
import assert from "node:assert/strict";
import { collectReferences, inspectStyles } from "../scripts/check-style-usage.mjs";

test("style usage retains literal DOM hooks, dataset names and dynamic families", t => {
  const referenced = collectReferences([
    '<div id="board" class="row" data-active></div>',
    "el.classList.toggle('selected'); el.dataset.retryState = value; el.dataset['currentId'] = id;",
    'el.className = `status-${state} team-${kind}-${size}`; el.id = "pane-" + key;'
  ]);
  const css = `#board .row.selected[data-active][data-retry-state][data-current-id] {}
    #pane-list .status-waiting.team-private-small {}
    .parent-missing .selected, .row, #missing-id, [data-removed], .board, #row {}`;
  const { selectors, candidates } = inspectStyles(css, referenced);
  assert.equal(selectors, 8);
  assert.deepEqual(candidates.map(item => item.missing), [".parent-missing", "#missing-id", "[data-removed]", ".board", "#row"]);
  t.diagnostic(`Checked ${selectors} branches. Missing hooks: ${candidates.map(item => item.missing).join(", ")}`);
});

test("style usage respects nested rules, selector alternatives, negation and quoted CSS", t => {
  const referenced = collectReferences(['<main class="live">']);
  const css = `/* .comment {} */
    @keyframes pulse { from { opacity:0 } 50% { opacity:.5 } }
    @media (max-width:800px) { .live {
      content:"{ .unused, #unused; }";
      :is(.absent, .live):not(.excluded) {}
      &:has(:where(.gone, #lost)) {}
      [title="#not-an-id, .not-a-class"] {}
      .old, .live { background:url("data:image/svg+xml;{}"); }
    } }`;
  const { selectors, candidates } = inspectStyles(css, referenced);
  assert.equal(selectors, 6);
  assert.deepEqual(candidates.map(item => [item.line, item.missing]), [[6, ".gone | #lost"], [8, ".old"]]);
  t.diagnostic(`CSS nested at-rules, style rules and selector functions yielded ${candidates.length} review candidates`);
});

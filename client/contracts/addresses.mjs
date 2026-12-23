// A pasted address and a menu selection resolve identically on every client.
// Mask quoted material and file references before looking at names.
/**
 * @param {string} text
 * @param {Array<{id:string,name:string}>} members
 * @param {Array<{id:string,name:string}>} picked
 * @returns {{ids:string[],issue?:string}}
 */
export function resolveAddresses(text, members, picked = []) {
  const plain = text.replace(/^\s*>.*$|```[^]*?(?:```|$)|`[^`\n]*`|“[^”]*”|"[^"\n]*"|(?:https?:\/\/|(?:^|\s)[.~]?\/)[^\s]+/gm, ' ');
  const ids = new Set();
  for (const hit of plain.matchAll(/(?:^|\p{Script=Han}|[^\p{L}\p{N}_.@/#=])@(?=\S)/gu)) {
    const tail = plain.slice(hit.index + hit[0].length);
    const matches = members.filter(m => m.name && tail.startsWith(m.name) &&
      /^(?:$|[\s,，、。.!！?？:：;；)）])/u.test(tail.slice(m.name.length)));
    const length = Math.max(...matches.map(m => m.name.length));
    const best = matches.filter(m => m.name.length === length);
    const exact = best.filter(m => picked.some(p => p.id === m.id && p.name === m.name));
    const target = exact.length === 1 ? exact[0] : best.length === 1 ? best[0] : null;
    if (!target) return { ids: [], issue: best.length ? 'ambiguous' : 'unknown' };
    ids.add(target.id);
  }
  return { ids: [...ids] };
}

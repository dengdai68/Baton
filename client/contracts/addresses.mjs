// Text-only API callers may omit IDs. Composers always pass their explicit selection, even when empty.
// Mask quoted material and file references before looking at names.
/**
 * @param {string} text
 * @param {Array<{id:string,name:string}>} members
 * @param {Array<{id:string,name:string}>} [picked]
 * @returns {{ids:string[],issue?:string}}
 */
export function resolveAddresses(text, members, picked) {
  if (picked) {
    const ids = [...new Set(picked.map(tag=>tag.id))];
    return ids.every(id=>members.some(m=>m.id===id)) ? {ids} : {ids:[],issue:'unavailable'};
  }
  const plain = text.replace(/^\s*>.*$|```[^]*?(?:```|$)|`[^`\n]*`|“[^”]*”|"[^"\n]*"|(?:https?:\/\/|(?:^|\s)[.~]?\/)[^\s]+/gm, ' ');
  const ids = new Set();
  for (const hit of plain.matchAll(/(?:^|\p{Script=Han}|[^\p{L}\p{N}_.@/#=])@(?=\S)/gu)) {
    const tail = plain.slice(hit.index + hit[0].length);
    const matches = members.filter(m => m.name && tail.startsWith(m.name) &&
      /^(?:$|[\s,，、。.!！?？:：;；)）])/u.test(tail.slice(m.name.length)));
    const length = Math.max(...matches.map(m => m.name.length));
    const best = matches.filter(m => m.name.length === length);
    const target = best.length === 1 ? best[0] : null;
    if (!target) return { ids: [], issue: best.length ? 'ambiguous' : 'unknown' };
    ids.add(target.id);
  }
  return { ids: [...ids] };
}

/** @typedef {{id:string,name:string,start:number,end:number}} Mention */
/** Preserve only picked ranges outside the edited span. Offsets are UTF-16 on both clients.
 * @param {string} before @param {string} after @param {Mention[]} tags @param {number} [caret]
 */
export function editMentions(before, after, tags, caret = after.length) {
  if (!tags.length || before === after) return tags;
  const delta = after.length - before.length;
  let left = 0, right = after.length;
  while (right > caret && right > delta && before[right-1-delta] === after[right-1]) right--;
  while (left < Math.min(right, right-delta) && before[left] === after[left]) left++;
  while (right > Math.max(left,left+delta) && before[right-1-delta] === after[right-1]) right--;
  return tags.flatMap(tag => {
    if (tag.end <= left) return [tag];
    if (tag.start >= right-delta) return [{...tag,start:tag.start+delta,end:tag.end+delta}];
    return [];
  });
}

/** @param {string} text @param {Mention[]} tags @param {number} start @param {number} end @param {{id:string,name:string}} member */
export function insertMention(text, tags, start, end, {id,name}) {
  const label = '@'+name, caret = start+label.length+1;
  const value = text.slice(0,start)+label+' '+text.slice(end);
  const mentions = editMentions(text,value,tags,caret).filter(t=>t.end<=start || t.start>=caret);
  mentions.push({id,name,start,end:caret-1});
  return {value,caret,mentions:mentions.sort((a,b)=>a.start-b.start)};
}

/** @param {string} value @param {Mention[]} mentions */
export function mentionParts(value, mentions) {
  const parts = [];
  let offset = 0;
  for (const tag of mentions) {
    if (value.slice(tag.start,tag.end) !== '@'+tag.name) continue;
    if (tag.start > offset) parts.push({text:value.slice(offset,tag.start),tag:false});
    parts.push({text:'@'+tag.name,tag:true});
    offset=tag.end;
  }
  if (offset<value.length) parts.push({text:value.slice(offset),tag:false});
  return parts;
}

/** Encode only selected ranges. Unselected text, including names, is literal.
 * @param {string} text @param {Mention[]} [tags]
 */
export function encodeMentions(text,tags=[]) {
  let result = '', offset = 0;
  for (const tag of tags) {
    if (tag.start < offset || text.slice(tag.start,tag.end) !== '@'+tag.name) continue;
    result += text.slice(offset,tag.start) + '<mention:'+tag.id+'/>';
    offset = tag.end;
  }
  return result + text.slice(offset);
}

/** Resolve only actual message tags. Never synthesize a tag from delivery metadata.
 * @param {string} content @param {Array<{id:string,name:string}>} members
 */
export function messageMentions(content,members) {
  if (!content?.includes('<mention:')) return [];
  const ids = new Set(Array.from(content.matchAll(/<mention:([^<>\s/]+)\/>/g), match=>match[1]));
  return members.filter(member=>ids.has(member.id)).map(({id,name})=>({id,name}));
}

/** @param {string|{id:string,name:string}} member */
export function mentionKey(member) {
  return typeof member === 'string' ? '@'+member : '<mention:'+member.id+'/>';
}

/** @param {string} token @param {Array<string|{id:string,name:string}>} members */
export function mentionLabel(token,members) {
  const member = members.find(item=>mentionKey(item)===token);
  return member && typeof member !== 'string' ? '@'+member.name : token;
}

/** Native editors can report the caret before or after the text change.
 * @param {string} before
 * @param {string} after
 * @param {{start:number,end:number}} selection
 */
export function insertedMentionAt(before, after, {start,end}) {
  if (before === after) return null;
  if (after[start] === '@' && after === before.slice(0,start)+'@'+before.slice(end)) return start;
  if (start === end && after[start-1] === '@' && after === before.slice(0,start-1)+'@'+before.slice(start-1)) return start-1;
  return null;
}

/** Prevent Markdown autolinks from consuming the mention: URI scheme.
 * @param {string} text
 */
export function mentionMarkdown(text) {
  return text.replace(/<mention:([^<>\s/]+)\/>/g, '&lt;mention:$1/&gt;');
}

// Marked discards reference definitions (including duplicates) before rendering.
// A log prefix such as [host:8000]: is ordinary text, even on a line by itself.
export function messageTokenizer(Tokenizer) {
  const tokenizer = new Tokenizer();
  const definition = tokenizer.def.bind(tokenizer);
  tokenizer.def = source => /^ {0,3}\[[\w.-]+:\d{1,5}\]:/.test(source) ? undefined : definition(source);
  return tokenizer;
}

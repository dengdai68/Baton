const screens = new Set(['task','chat','settings','projects','agents','teams']);

// The native marker and wire format both require exactly 13 decimal digits.
export function logTime(now=Date.now()) {
  const ms=Number.isSafeInteger(now) ? Math.max(0,Math.min(now,9999999999999)) : 0;
  return String(ms).padStart(13,'0');
}

export function validAction(line:string) {
  return /^\d{13} (touch|open) (task|chat|settings|projects|agents|teams|other)$/.test(line);
}

function screenName(segments:readonly string[]) {
  return segments.map(part=>part==='tasks'?'task':part==='chats'?'chat':part).find(part=>screens.has(part)) ?? 'other';
}

export function crashPage(segments:readonly string[]) {
  if(segments[0]==='task' && ['members','details','compose','console','file','files','browse','confirm'].includes(segments[1])) {
    return 'task.'+segments[1];
  }
  return screenName(segments);
}

export function actionLine(kind:'open'|'touch', segments:readonly string[], now=Date.now()) {
  return logTime(now)+' '+kind+' '+screenName(segments);
}

// String stacks have no trustworthy message/frame boundary. Only this fixed
// category may cross the native storage or workspace upload boundary.
export function jsCategory(name:unknown) {
  switch(name) {
    case 'TypeError': case 'RangeError': case 'ReferenceError': case 'SyntaxError': return 'js:'+name;
    default: return 'js:Error';
  }
}

export function reportReason(marker:string) {
  return marker.startsWith('js:') ? jsCategory(marker.slice(3).split(' ',1)[0]) : marker;
}

// Local stack formatting only. Never persist or upload parsed positions.
export function jsReason(error:Error) {
  const category=jsCategory(error.name);
  const type=category.slice(3);
  // Engines may cache the original message in stack before a later redaction.
  // Never search for the current message inside arbitrary stack text.
  const stack=error.stack;
  const message=error.message;
  if(typeof stack!=='string' || typeof message!=='string' || !message) return category;
  const header=[type+': '+message,type+' '+message].find(value=>stack.startsWith(value+'\n'));
  if(!header && !stack.startsWith(type+'\n')) return category;
  const frames=stack.slice((header ?? type).length+1);
  const positions=frames.split('\n').slice(0,39)
    .map(line=>line.match(/^\s*at\s+(?:[^()\n]+\()?(?:address at )?[^()\s]+\.(?:js|bundle|jsbundle)(?:\?[^()\s]*)?:(\d{1,10}:\d{1,10})\)?\s*$/)?.[1])
    .filter(Boolean).slice(0,10);
  return [category,...positions].join(' ');
}

// Each session has at most 24 chunks of 96 ASCII lines (<=32 bytes each),
// a 1,024-byte owner record and a 1,500-byte fatal marker. 120 pending + 1 current < 10 MB.
export const slots=120, chunks=24, lines=96;
export function sessions(files:string[]) {
  const ids=new Set<string>();
  for(const file of files) {
    const id=/^baton-(?:fatal|log)-(-?\d{1,16}-[a-z0-9]{1,16})(?:\.\d+)?$/.exec(file)?.[1];
    if(id) ids.add(id);
  }
  return [...ids].sort();
}

export function matchingOwner(saved:string, installationId:string, addedAt:number) {
  return !!installationId && saved===JSON.stringify([installationId,addedAt]);
}

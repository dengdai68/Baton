export function loginOrigin(input: string): string {
  const value = input.trim();
  const invalid = () => new Error('请输入有效的工作空间地址');
  if (!value) throw invalid();
  const url = new URL(value.includes('://') ? value : 'https://' + value);
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.hostname.includes('..') || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.port === '0') throw invalid();
  return url.origin;
}

/** Only probe the default Mac listener for an unqualified LAN address. */
export async function localHttpSuggestion(input: string, hasTls: (origin: string) => Promise<boolean>,
  isWorkspace: (origin: string) => Promise<boolean>): Promise<string | null> {
  const value = input.trim();
  if (value.includes('://')) return null;
  const secure = loginOrigin(value);
  const {hostname} = new URL(secure);
  const port = value.replace(/\/$/, '').match(/:(\d+)$/)?.[1];
  if (port && port !== '9582' && port !== '9584') return null;
  const local = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname) && /^\d+(\.\d+){3}$/.test(hostname)
    || hostname.endsWith('.local') || /^\[(?:f[cd]|fe[89ab])/.test(hostname);
  if (!local || await hasTls(secure)) return null;
  const direct = 'http://' + hostname + ':' + (port || '9582');
  return await isWorkspace(direct) ? direct : null;
}

export function relayInvitation(input: string) {
  const invalid = () => new Error('配对地址无效');
  if (input.length > 2048) throw invalid();
  const link = new URL(input.trim());
  if (link.protocol !== 'baton:' || link.hostname !== 'pair' || link.username || link.password || link.port || link.pathname || link.hash) throw invalid();
  const params = link.searchParams;
  const fields = ['v','relay','fp','r','t'];
  if ([...params.keys()].length !== fields.length || fields.some(field => params.getAll(field).length !== 1)) throw invalid();
  const host = params.get('relay')!, route = params.get('r')!, pin = params.get('fp')!, token = params.get('t')!;
  const version = params.get('v');
  const address = version === '1' ? 'https://' + host : host;
  if (version !== '1' && version !== '2' || !/^https?:\/\/[a-z0-9.\-\[\]:]+$/i.test(address)) throw invalid();
  if (!/^[a-f0-9]{32}$/.test(route) || !/^[a-f0-9]{64}$/.test(pin) || !/^[a-zA-Z0-9_-]{43}$/.test(token)) throw invalid();
  return {relay:loginOrigin(address), route, pin, token};
}

// Keep the single-use credential out of navigation history and persisted route parameters.
let pending = '';
const listeners = new Set<() => void>();
export function onPairingLink(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setPairingLink(value: string) {
  pending = value;
  for (const listener of listeners) listener();
}
export function takePairingLink() { const value = pending; pending = ''; return value; }

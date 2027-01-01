import { edition } from "../client/desktop-edition.mjs";
import { validateInput as inputIssue } from '../client/contracts/validate.mjs';
import { open, lstat, mkdir, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';

export const maxBytes = 1024 * 1024;
export class CliError extends Error {
  constructor(code, message, hint, exitCode = 2, status) { super(message); Object.assign(this, { code, hint, exitCode, ...(status ? { status } : {}) }); }
}
export const usage = (message, hint = '在原命令后加 --help 查看参数；完整字段示例可用 ' + edition.cli + ' schema agents 查看。') => new CliError('USAGE', message, hint);

export async function readBounded(stream, limit = maxBytes) {
  const chunks = []; let bytes = 0;
  for await (const chunk of stream) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > limit) { stream.destroy?.(); throw usage('输入超过大小上限', '配置JSON最多1MiB，密码最多128字符；不要传完整仓库或日志。'); }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function readInput(path, stdin) {
  if (!path) throw usage('写命令需要 --file JSON文件 或 --file -');
  let body;
  try {
    if (path === '-') {
      if (stdin.isTTY) throw usage('--file - 需要管道输入JSON，不在终端等待输入');
      body = await readBounded(stdin);
    } else {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!(await file.stat()).isFile()) throw usage('配置输入必须是常规文件');
        body = await readBounded(file.createReadStream({ autoClose: false }));
      } finally { await file.close(); }
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw usage('无法读取配置文件', '检查 --file 路径、读取权限和文件类型；不跟随文件符号链接。');
  }
  let value;
  try { value = JSON.parse(body); }
  catch { throw usage('配置必须是有效JSON对象', '使用 schema 的 example；不要传 Markdown 围栏、截断JSON或注释。输入原文不会回显。'); }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) validateInput(value, { type: 'object' });
  return value;
}

// Translate the shared first violation into the established CLI exit code and recovery hint.
export function validateInput(value, schema, path = 'input', partial = false) {
  const issue = inputIssue(value, schema, path, partial);
  if (issue) {
    const hint = issue.rule === 'additionalProperties' ? '对照 schema 的 properties 修正字段；不会静默忽略或回显字段内容。' : undefined;
    throw usage(issue.message, hint);
  }
}

function privateStat(info) {
  return (!process.getuid || info.uid === process.getuid()) && (info.mode & 0o077) === 0;
}
export function defaultEndpointFile(home = homedir()) { return join(home, edition.configDir, 'desktop-endpoint.json'); }
export async function resolveEndpoint(endpointFile = defaultEndpointFile(), fetcher = fetch, onInstance) {
  if (!isAbsolute(endpointFile)) throw usage('--endpoint-file 必须是绝对路径');
  const unavailable = (message, hint) => new CliError('CLIENT_UNAVAILABLE', message, hint, 5);
  let file, endpoint;
  try {
    const parent = await lstat(dirname(endpointFile));
    if (!parent.isDirectory() || !privateStat(parent)) throw unavailable('本机服务连接目录不安全', '请使用本用户拥有的 0700 目录，不能使用符号链接。');
    file = await open(endpointFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || !privateStat(info)) throw unavailable('本机服务连接文件不安全', '请使用本用户拥有的 0600 常规文件。');
    if (info.size > 1024) throw unavailable('本机服务连接文件格式无效', '请在 Baton 中检查本机服务，重新生成连接信息。');
    endpoint = JSON.parse(await readBounded(file.createReadStream({ autoClose: false }), 1024));
  } catch (error) {
    if (error instanceof CliError && error.code === 'CLIENT_UNAVAILABLE') throw error;
    if (error.code === 'ENOENT') throw unavailable('未找到本机服务连接文件', '请启动 Baton 并等待本机服务就绪；保留在菜单栏即可。');
    if (error instanceof SyntaxError) throw unavailable('本机服务连接文件格式无效', '请在 Baton 中检查本机服务，重新生成连接信息。');
    throw unavailable('本机服务连接文件无法安全读取', '检查文件权限、所有者和路径，连接文件不能是符号链接。');
  } finally { await file?.close(); }
  const { origin, instanceId } = endpoint || {};
  if (!/^http:\/\/127\.0\.0\.1:(?:[1-9]\d{0,4})$/.test(origin) || Number(origin.split(':').at(-1)) > 65535 || !/^[a-f0-9-]{36}$/.test(instanceId)) {
    throw unavailable('本机服务连接地址或实例标识无效', '请在 Baton 中检查本机服务，重新生成连接信息。');
  }
  let health;
  try {
    const response = await fetcher(origin + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw unavailable('本机服务健康检查返回 HTTP ' + response.status, '请在 Baton 设置中检查本机服务状态。');
    health = await response.json();
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (error.name === 'TimeoutError') throw unavailable('本机服务健康检查超时（10 秒）', '窗口可保留在菜单栏；请稍后重试，并检查本机服务是否繁忙。');
    if (error instanceof SyntaxError) throw unavailable('本机端口返回了无效的健康检查结果', '请在 Baton 中检查本机服务和连接信息。');
    throw unavailable('无法连接到 Baton 的本机服务', '窗口可保留在菜单栏；请在 Baton 设置中检查本机服务是否已启动。');
  }
  if (health?.service !== 'baton-control-plane' || health.instanceId !== instanceId) throw unavailable('本机服务身份与连接文件不一致', '请等待 Baton 完成服务切换后重试。');
  onInstance?.(instanceId);
  return origin;
}
export function createClient({ endpointFile, sessionFile, fetcher = fetch, home = homedir() } = {}) {
  endpointFile ||= defaultEndpointFile(home);
  const useDesktop = sessionFile === undefined;
  sessionFile ||= join(home, edition.configDir, 'cli-session.json');
  if (!isAbsolute(sessionFile)) throw usage('--session-file 必须是绝对路径');
  sessionFile = resolve(sessionFile);
  let origin, connection, instanceId;
  // Resolve once, after command validation, before reading or sending a session.
  const connect = () => connection ||= resolveEndpoint(endpointFile, fetcher, value => { instanceId = value; }).then(value => { origin = value; });
  async function checkParent(create = false) {
    if (create) await mkdir(dirname(sessionFile), { recursive: true, mode: 0o700 });
    const parent = await lstat(dirname(sessionFile));
    if (!parent.isDirectory() || parent.isSymbolicLink() || !privateStat(parent)) throw new CliError('SESSION_FILE', '会话目录必须由本用户拥有且仅本用户可访问', '选择专用0700目录，不要用共享目录或符号链接。', 3);
  }
  async function readSession(optional = false) {
    await connect();
    let file;
    try {
      await checkParent();
      file = await open(sessionFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const info = await file.stat();
      if (!info.isFile() || !privateStat(info) || info.size > 4096) throw new Error('unsafe');
      const saved = JSON.parse(await readBounded(file.createReadStream({ autoClose: false }), 4096));
      if (saved.origin !== origin || !/^baton_session=[a-f0-9]{64}$/.test(saved.cookie) || (saved.expiresAt !== null && (!Number.isFinite(saved.expiresAt) || saved.expiresAt <= Date.now()))) throw new Error('invalid');
      if (saved.refreshCookie !== undefined && !/^baton_refresh=[0-9a-f]{64}$/.test(saved.refreshCookie)) throw new Error('invalid refresh cookie');
      return saved;
    } catch (error) {
      if (optional && error.code === 'ENOENT') return null;
      if (error instanceof CliError && error.code === 'SESSION_FILE') throw error;
      throw new CliError('AUTH_REQUIRED', '客户端未登录，且独立 CLI 会话不存在、已过期或文件不可安全读取', '先在客户端登录，CLI 将自动使用授权；也可运行 ' + edition.cli + ' auth login --username 你的用户名，隐藏输入密码。', 3);
    } finally { await file?.close(); }
  }
  async function desktopSession() {
    if (!useDesktop) return null;
    await connect();
    let file;
    try {
      const path = join(dirname(endpointFile || defaultEndpointFile()), 'desktop-cli-session.json');
      // Endpoint resolution already checked the directory ownership and mode.
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const info = await file.stat();
      if (!info.isFile() || !privateStat(info) || info.size > 4096) throw new Error('unsafe');
      const saved = JSON.parse(await readBounded(file.createReadStream({ autoClose: false }), 4096));
      if (saved.origin !== origin || saved.instanceId !== instanceId || !/^baton_session=[a-f0-9]{64}$/.test(saved.cookie) || saved.expiresAt !== null && (!Number.isFinite(saved.expiresAt) || saved.expiresAt <= Date.now())) return null;
      const response = await fetcher(origin + '/api/auth/session', { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { Origin: origin, Cookie: saved.cookie } });
      if (response.status === 401) return null;
      if (!response.ok) throw new Error('validation failed');
      return { ...saved, source: 'desktop' };
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new CliError('SESSION_FILE', '客户端 CLI 授权无法安全读取或验证', '请在客户端重新连接或登录；不会读取浏览器 Cookie/数据库。显式 --session-file 可使用独立会话。', 3);
    } finally { await file?.close(); }
  }
  async function request(path, { method = 'GET', body, cookie, authenticated = true, timeoutMs = 120000, outputFile } = {}) {
    await connect();
    const session = cookie === undefined && authenticated ? (await desktopSession() || await readSession()) : null;
    const streamed=Boolean(body?.[Symbol.asyncIterator]),binary=Buffer.isBuffer(body)||streamed;
    let response, value;
    try {
      response = await fetcher(origin + path, { method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { Origin: origin, 'Content-Type': binary ? 'application/octet-stream' : 'application/json', ...(cookie || session ? { Cookie: cookie || [session.cookie,session.refreshCookie].filter(Boolean).join("; ") } : {}) }, ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body),...(streamed?{duplex:'half'}:{}) }) });
      if(outputFile && response.ok) {
        let file;
        try {file=await open(resolve(outputFile),'wx',0o600);}
        catch {throw new CliError('OUTPUT_FILE','无法新建下载文件，目标可能已存在','选择新的 --output 文件路径；不会覆盖已有文件或符号链接。',2);}
        try {
          for await(const chunk of response.body)await file.writeFile(chunk);
          value={path:resolve(outputFile),bytes:(await file.stat()).size};
        } catch(error) {await file.close();file=null;await unlink(resolve(outputFile));throw error;}
        finally {await file?.close();}
      } else value = JSON.parse(await readBounded(response.body, 16 * maxBytes));
    } catch(error) {
      if(error instanceof CliError)throw error;
      throw new CliError('CONNECTION_UNCERTAIN', '客户端服务未连接、超时或响应无法确认', method === 'GET' ? '确认 Baton 客户端正在运行，再查询；不自动切换实例。' : '写操作可能已经提交：先list/get核验再决定重试；不自动重发。', 5);
    }
    if (!response.ok) {
      const authFailure = response.status === 401 || response.status === 403;
      throw new CliError(authFailure ? 'AUTH_REQUIRED' : 'SERVER_REJECTED', String(value?.error || `HTTP ${response.status}`).slice(0, 800), authFailure ? '先在客户端登录；也可独立运行 auth login。退出或重置后旧授权失效。' : '检查字段、引用ID、Provider兼容性或被引用限制；先get/list核验，不重复创建。', authFailure ? 3 : 4, response.status);
    }
    return { value, response };
  }
  async function saveSession(saved) {
    await checkParent(true);
    try { const current = await lstat(sessionFile); if (!current.isFile() || !privateStat(current)) throw new Error('unsafe'); }
    catch (error) { if (error.code !== 'ENOENT') throw new CliError('SESSION_FILE', '拒绝覆盖不安全的会话文件', '选择本用户专用0600常规文件；不覆盖符号链接或其他用户文件。', 3); }
    const temporary = `${sessionFile}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify(saved)); } finally { await file.close(); }
      await rename(temporary, sessionFile);
    } finally { await unlink(temporary).catch(() => {}); }
  }
  return {
    request: async (path, options) => (await request(path, options)).value,
    download: async (path, outputFile) => (await request(path,{outputFile})).value,
    async login(username, password) {
      let previous;
      try { previous = await readSession(true); } catch (error) { if (error.code !== 'AUTH_REQUIRED') throw error; }
      const { value, response } = await request('/api/auth/login', { method: 'POST', body: { username, password }, authenticated: false, cookie: previous && [previous.cookie,previous.refreshCookie].filter(Boolean).join("; ") });
      const cookie = response.headers.get('set-cookie')?.match(/(?:^|,\s*)baton_session=[a-f0-9]{64}(?=;)/)?.[0]?.replace(/^,\s*/, '');
      if (!cookie || (value.expiresAt !== null && !Number.isFinite(value.expiresAt))) throw new CliError('AUTH_REQUIRED', '登录响应缺少有效会话', '确认目标实例仍在运行，不使用代理或手工cookie。', 3);
      const refreshCookie = response.headers.get('set-cookie')?.match(/(?:^|,\s*)(baton_refresh=[a-f0-9]{64})(?=;)/)?.[1];
      try { await saveSession({ origin, cookie, refreshCookie, expiresAt: value.expiresAt }); }
      catch { await request('/api/auth/logout', { method: 'POST', body: {}, authenticated: false, cookie }).catch(() => {}); throw new CliError('SESSION_FILE', '登录后无法安全保存CLI会话，已尝试撤销新会话', '选择本用户专用0700目录和0600文件，并检查磁盘空间。', 3); }
      return { username: value.username, expiresAt: value.expiresAt, sessionFile };
    },
    async logout() {
      let session;
      try { session = await readSession(true); } catch (error) { if (error.code !== 'AUTH_REQUIRED') throw error; }
      if (!session) return { loggedOut: false, message: '没有独立 CLI 会话；共享授权请在客户端退出登录。' };
      await request('/api/auth/logout', { method: 'POST', body: {}, cookie: [session.cookie,session.refreshCookie].filter(Boolean).join("; ") });
      await unlink(sessionFile);
      return { loggedOut: true };
    }
  };
}

import {RUNTIME_PROVIDERS} from "../../client/runtime-providers.mjs";
import { dirname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { accessSync, statSync, constants } from 'node:fs';
import { delimiter, resolve } from 'node:path';

export const protectedRuntimeEnvironment = /(?:MCP|HOOK|SKILL|PLUGIN|SUBAGENT|TEAMMATE|MARKETPLACE|AGENT_TEAM|_HELPER|_WRAPPER|SHELL_PREFIX|SETTINGS|ADDITIONAL_DIRECTORIES)|^(?:BATON_|ELECTRON_|DYLD_|LD_|NODE_|XDG_|BASH_ENV$|ENV$|ZDOTDIR$|HOME$|PATH$|CLAUDE_CONFIG_DIR$|CLAUDE_CODE_(?:SHELL|EXEC)|GEMINI_CLI_HOME$|QWEN_HOME$|PI_CODING_AGENT_DIR$|KIMI_CODE_HOME$|OPENCODE_CONFIG)/i;

// Presence only: use the same executable search environment as actual calls.
// Never start a CLI, load credentials or equate installation with login/health.
export function runtimeInstalled(provider, options = {}) {
  return Boolean(runtimeExecutable(provider, options));
}

export function runtimeExecutable(provider, options = {}) {
  const command = options.command || RUNTIME_PROVIDERS[provider]?.command;
  if (!command) return false;
  const environment = cliEnvironment(command, {}, options);
  for (const directory of (environment.PATH || '').split(delimiter).filter(Boolean)) {
    try {
      const path = resolve(directory, command);
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch { /* continue PATH lookup */ }
  }
  return null;
}

// GUI apps do not inherit interactive shell profiles. Preserve the operator's
// existing precedence; only append documented, deterministic fallback paths.
export function cliEnvironment(command, extra = {}, { environment = process.env, platform = process.platform, homeDirectory = homedir() } = {}) {
  const result = { ...environment, ...extra };
  delete result.ELECTRON_RUN_AS_NODE;
  delete result.BATON_BOOTSTRAP_TOKEN;
  // Plugin installations are immutable inputs, not Python cache directories.
  // Inherited by local tools; not a filesystem sandbox or an access restriction.
  result.PYTHONDONTWRITEBYTECODE = '1';
  if (platform === 'darwin') {
    const fallback = [
      ...(isAbsolute(command) ? [dirname(command)] : []),
      ...(command==='opencode'?[join(homeDirectory,'.opencode','bin')]:[]), join(homeDirectory, '.local', 'bin'), join(homeDirectory, '.npm-global', 'bin'), join(homeDirectory, '.volta', 'bin'),
      '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'
    ];
    result.PATH = [...new Set([...(result.PATH ? result.PATH.split(':') : []), ...fallback])].join(':');
  }
  return result;
}

import {projectRepositorySkills} from './runtime/repository-skills.mjs';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {diagnostic} from './diagnostics.mjs';

const scans = new WeakMap(); // One RunFiles per active run, shared by parallel members.
const shellTool = /^(?:bash|shell|shellToolCall|shell_command|command_execution|exec_command|run_shell_command|execute_command|terminal|run_command)$/i;

function readOnly(field) {
  if (!field?.text || field.truncated || field.redacted) return false;
  let command = field.text.trim();
  if (command.startsWith('{')) {
    try { const args = JSON.parse(command); command = String(args.command ?? args.cmd ?? '').trim(); }
    catch { return false; }
  }
  command = command.replace(/^(?:\/\S+\/)?(?:ba|z)?sh -l?c '([^']*)'$/, '$1');
  if (/[;&<>$`\n\\]/.test(command) || /--(?:output|pre|exec|open-files-in-pager)\b/.test(command)) return false;
  return command.split('|').every(part => /^(?:pwd|ls|cat|head|tail|wc|stat|rg|grep|git(?:\s+-C\s+\S+)?\s+(?:status|log|diff|show|ls-files|rev-parse))(?:\s|$)/.test(part.trim()));
}

export async function flushWorkspaceScan(files) {
  const state = scans.get(files);
  if (!state) return;
  clearTimeout(state.timer);
  if (state.dirty) {
    state.dirty = false;
    state.pending = Promise.resolve(state.pending)
      .then(() => files.registerWorkingRepositories(state.task))
      .catch(error => diagnostic('workspace.registration_failed',{error}));
  }
  await state.pending;
}

export async function withWorkspaceHooks(files, task, input, invoke) {
  let state = scans.get(files);
  if (!state) {
    state = {task, active:0};
    scans.set(files,state);
  }
  const running = new Set();
  function finish(count) {
    state.active -= count;
    state.dirty = true;
    if (!state.active) state.timer = setTimeout(() => flushWorkspaceScan(files),5000).unref();
  }
  function onEvent(event) {
    const {presentation,toolUseId,toolResultId,toolName} = event.data ?? {};
    if (presentation === 'tool' && shellTool.test(toolName) && !running.has(toolUseId) && !readOnly(event.content?.fields?.input)) {
      clearTimeout(state.timer);
      running.add(toolUseId);
      state.active++;
    } else if (presentation === 'tool_result' && running.delete(toolResultId)) {
      finish(1);
    }
    return input.onEvent?.(event);
  }

  // A handoff needs freshly cloned Skills even inside the debounce window.
  if (state.active) await state.pending;
  else await flushWorkspaceScan(files);
  const directory = await mkdtemp(join(tmpdir(),'af-workspace-'));
  try {
    let repositories;
    try { repositories = await files.knownWorkingRepositories(task); }
    catch (error) { diagnostic('workspace.registration_failed',{error}); }
    const repositorySkills = repositories?.length
      ? await projectRepositorySkills(task.workspacePath,repositories,directory,input.runtime.provider)
      : undefined;
    return await invoke({...input,repositorySkills,onEvent});
  } finally {
    if (running.size) finish(running.size);
    await rm(directory,{recursive:true,force:true});
  }
}

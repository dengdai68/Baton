declare module '@shared/console-projections.mjs' {
  export function messageFilePath(href: string, root?: string, scope?: {runId?: string; documentPath?: string}): string | null;
  export function createGitLabelScanner(
    read: (path: string) => Promise<{ isGitRepository: boolean; gitBranch?: string | null; gitShortCommit?: string | null }>,
    publish: (path: string, label: string) => void,
  ): (paths: string[], refresh?: boolean) => void;
  export function withProjectColors<T extends {color:string}>(projects:T[]): Array<T & {tint:{light:string; dark:string}}>;
  export const STATUS_TEXT: Record<string, string>;
  export const EVENT_KIND_LABEL: Record<string, string>;
  export const TASK_FILTERS: ReadonlyArray<{ id: string; label: string }>;
  export function refreshProjectionLabels(): void;
  export function taskNeedsAttention(status: string): boolean;
  export function taskMatchesFilter(status: string, filter: string): boolean;
  export function taskActionLabel(status: string): string;
  export function partyName(type: string | null | undefined, name: string | null | undefined): string;
  export function workflowDisplay<T>(snapshot: T): T;
  export type AutoRetry = { attempt: number; limit: number; nextRetryAt: string };
  export function autoRetryLabel(retry?: AutoRetry | null): string;
  export function earliestAutoRetry(deliveries: { autoRetry?: AutoRetry | null }[]): AutoRetry | undefined;
  export function formatRelativeTime(iso: string, now?: number): string;
  export function formatExactTime(iso: string): string;
  export function formatNextTriggerTime(value: string, timeZone?: string, now?: number): string;
  export function formatMessageTime(iso: string, now?: Date): string;
  export function classifyEvent(event: any): string;
  export function displayText(event: any): string;
  export function isTransportFrame(event: any): boolean;
  export function retainsConsoleEvent(event: any): boolean;
  export function workspaceAgents(workspace: any, agents?: any[], options?: { includeDeleted?: boolean }): any[];
  export function roleExecutionStatus(run: any, traces: any[], agentId: string, dispatches?: any[]): {
    active: boolean; failed: boolean; state: string; traceCount: number; label: string; activeTrace: any;
  };
  export function workflowProgressRows(workspace: any): Array<{
    node: { id: string; title?: string }; status: 'pending' | 'running' | 'completed' | 'skipped' | 'blocked'; label: string;
  }>;
  export function buildConsoleEntries(events: any[]): any[];
  export function mentionables(agents: any[]): Array<{ id: string; name: string; color?: string }>;
  export function collaborationRecords(workspace: any): any[];
  export function clarificationConversationRecords(records: import("../features/workspace/data").CollaborationRecord[]): import("../features/workspace/data").CollaborationRecord[];
  export function automationScheduleLabel(cron: string): string;
  export function providerLabel(agent: any): string;
  export function toolCommandSummary(toolName: string, inputText: string | undefined): string | null;
  export function isShellTool(toolName: string): boolean;
  export function shellCommandText(toolName: string, inputText: string | undefined): string | null;
  export function shellTokens(value: string): Array<{ kind: 'plain' | 'command' | 'option' | 'string' | 'comment' | 'variable' | 'operator'; text: string }>;
  export function toolFileInput(toolName: string, inputText: string | undefined): { filePath: string; content: string | null } | null;
  export function toolEditInput(toolName: string, inputText: string | undefined): { filePath: string; oldText: string; newText: string } | null;
  export function consoleContentTokens(value: unknown, options?: { json?: boolean; truncated?: boolean }): { json: boolean; tokens: Array<{ kind: 'plain' | 'attr' | 'string' | 'number' | 'literal'; text: string }> };
  export function workingDirectoryIcon(name: string, type: string): string;
  export function editDiff(oldText: string, newText: string, options?: { maxCells?: number }): { aligned: boolean; lines: Array<{ type: 'add' | 'del' | 'context'; text: string }> } | null;
}

declare module '@shared/runtime-providers.mjs' {
  export const RUNTIME_IDS: readonly string[];
  export function runtimeLabel(id: string): string;
}

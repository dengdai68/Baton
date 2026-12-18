import type { TaskCreateInput, TaskMoveInput } from '../../api/contracts.generated.ts';

export type Project = { id: string; name: string; color: string; archivedAt: string | null; count: number };
export type ProjectDirectory = { projects: Project[]; unassigned: number };

// The empty scope means all tasks. Only assignment requests convert "none" into null.
export const ALL = '';
export const NONE = 'none';
export function projectMatches(projectId: string | null | undefined, scope: string) {
  return scope === ALL || (projectId ?? NONE) === scope;
}
export function taskProject(scope: string, newName?: string): Pick<TaskCreateInput, 'newProject' | 'projectId'> {
  if (newName !== undefined) return { newProject: { name: newName.trim() } };
  return { projectId: scope && scope !== NONE ? scope : null };
}
export function moveInput(ids: string[], scope: string): TaskMoveInput {
  if (!scope || !ids.length) throw new Error('请选择任务和目标项目');
  return { taskIds: [...new Set(ids)], projectId: scope === NONE ? null : scope };
}
export function visibleProjects(projects: Project[], search: string, includeArchived: boolean) {
  const term = search.trim().toLowerCase();
  return projects.filter(item => (includeArchived || !item.archivedAt) && item.name.toLowerCase().includes(term))
    .sort((a,b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)));
}

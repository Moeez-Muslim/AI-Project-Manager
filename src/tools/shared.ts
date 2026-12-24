import { z } from 'zod';
import { formatDate } from '../core/dates.ts';
import { find, match, type Named } from '../core/names.ts';
import type { Backend, List, Member, Project, Task } from '../core/types.ts';

/** What it takes to show dates the way the user reads them. */
export interface View {
  timeZone: string;
  now: () => Date;
}

/** A project with everything needed to turn names into IDs and back. */
export interface Board {
  project: Project;
  lists: List[];
  members: Member[];
}

export const text = z.string().trim().min(1);

/** Some models send "" for a field they mean to leave out, so treat it that way. */
export const optionalText = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

export const DATE_HELP = 'YYYY-MM-DD, or YYYY-MM-DD HH:mm in local time.';

export const projectName = text.describe('The project name or ID.');

export async function openProject(backend: Backend, query: string): Promise<Board> {
  return loadBoard(backend, find('project', await backend.listProjects(), query));
}

export async function loadBoard(backend: Backend, project: Project): Promise<Board> {
  const [lists, members] = await Promise.all([
    backend.listLists(project.id),
    backend.listMembers(project.id),
  ]);
  return { project, lists, members };
}

/**
 * Finds what to change, which is something archived if it has to be restored.
 *
 * Models that fill in every field also send `archived: false` when they mean
 * that nothing changes, so it may turn out to be something that is still open.
 */
export async function findToChange<T extends Named>(
  kind: string,
  query: string,
  archived: boolean | undefined,
  load: (options: { archived: boolean }) => Promise<T[]>,
): Promise<{ item: T; restoring: boolean; open: T[] }> {
  const open = await load({ archived: false });
  if (archived === false) {
    const closed = await load({ archived: true });
    if (match(closed, query).length > 0 || match(open, query).length === 0) {
      return { item: find(`archived ${kind}`, closed, query), restoring: true, open };
    }
  }
  return { item: find(kind, open, query), restoring: false, open };
}

export const isOverdue = (task: Task, now: Date) =>
  !task.completed && task.due !== null && Date.parse(task.due) < now.getTime();

/** A task as the model sees it: names instead of IDs, and no empty fields. */
export function showTask(task: Task, board: Board, view: View) {
  const assignees = board.members
    .filter((member) => task.assigneeIds.includes(member.id))
    .map((member) => member.name);
  return {
    id: task.id,
    title: task.title,
    list: board.lists.find((list) => list.id === task.listId)?.name,
    ...(task.description && { description: task.description }),
    ...(assignees.length > 0 && { assignees }),
    ...(task.due && { due: formatDate(task.due, view.timeZone) }),
    ...(isOverdue(task, view.now()) && { overdue: true }),
    ...(task.completed && { completed: true }),
    ...(task.url && { url: task.url }),
  };
}

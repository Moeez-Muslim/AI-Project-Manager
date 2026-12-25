import { z } from 'zod';
import { parseDate } from '../core/dates.ts';
import { UserError } from '../core/errors.ts';
import { find, match } from '../core/names.ts';
import type { Backend, Member, NewTask, Project, Task } from '../core/types.ts';
import {
  type Board,
  DATE_HELP,
  findToChange,
  isOverdue,
  loadBoard,
  openProject,
  optionalText,
  projectName,
  showTask,
  text,
  type View,
} from './shared.ts';
import { defineTool, type Tool } from './tool.ts';

const MAX_FOUND = 100;
const PROJECTS_AT_ONCE = 10;

const memberNames = z.array(text).optional();

const findMembers = (board: Board, names: string[] = []) =>
  names.map((name) => find('member', board.members, name).id);

export function taskTools(backend: Backend, view: View): Tool[] {
  return [
    defineTool({
      name: 'find_tasks',
      title: 'Find tasks',
      description:
        'Searches tasks in one project or all of them, and returns their full details. ' +
        'Every filter is optional, and a task has to match all the ones given.',
      input: z.object({
        project: optionalText.describe('A project name or ID. Leave out to search all of them.'),
        text: optionalText.describe('Words that are in the title or description.'),
        assignee: optionalText.describe('The full name of a member, or "nobody".'),
        status: z
          .enum(['any', 'open', 'overdue', 'completed', 'archived'])
          .optional()
          .describe('Defaults to any, which is everything except archived tasks.'),
        due_from: optionalText.describe(`Due on or after this. ${DATE_HELP}`),
        due_to: optionalText.describe(`Due on or before this. ${DATE_HELP}`),
      }),
      effect: 'read',
      async run({ project, text, assignee, status = 'any', due_from, due_to }) {
        const all = await backend.listProjects();
        const projects = project ? [find('project', all, project)] : all;

        const from = due_from && parseDate(due_from, view.timeZone, 'start');
        const to = due_to && parseDate(due_to, view.timeZone, 'end');
        const words = text?.toLowerCase().split(/\s+/) ?? [];
        const now = view.now();
        const matches = (task: Task) =>
          (status !== 'open' || !task.completed) &&
          (status !== 'completed' || task.completed) &&
          (status !== 'overdue' || isOverdue(task, now)) &&
          (!from || (task.due !== null && task.due >= from)) &&
          (!to || (task.due !== null && task.due <= to)) &&
          words.every((word) => `${task.title}\n${task.description}`.toLowerCase().includes(word));

        const nobody = assignee?.toLowerCase() === 'nobody';
        const people = new Map<string, Member>();
        const search = async (candidate: Project) => {
          const tasks = await backend.listTasks(candidate.id, { archived: status === 'archived' });
          let found = tasks.filter(matches);
          if (found.length === 0 && !assignee) return [];

          const board = await loadBoard(backend, candidate);
          for (const member of board.members) people.set(member.id, member);
          if (nobody) {
            found = found.filter((task) => task.assigneeIds.length === 0);
          } else if (assignee) {
            const ids = match(board.members, assignee).map((member) => member.id);
            found = found.filter((task) => task.assigneeIds.some((id) => ids.includes(id)));
          }
          return found.map((task) => ({
            project: candidate.name,
            ...showTask(task, board, view),
          }));
        };

        const found = [];
        for (let i = 0; i < projects.length; i += PROJECTS_AT_ONCE) {
          const batch = projects.slice(i, i + PROJECTS_AT_ONCE);
          found.push(...(await Promise.all(batch.map(search))).flat());
        }

        // Someone who isn't in one project may be in another, so only complain
        // about an unknown name after looking everywhere.
        if (assignee && !nobody) find('member', [...people.values()], assignee);

        const hidden = found.length - MAX_FOUND;
        return {
          tasks: found.slice(0, MAX_FOUND),
          ...(hidden > 0 && { note: `${hidden} more tasks match. Narrow the search to see them.` }),
          ...(found.length === 0 &&
            words.length > 0 && {
              note: 'Nothing matches. The words may be different, so look again without "text".',
            }),
        };
      },
    }),

    defineTool({
      name: 'create_tasks',
      title: 'Create tasks',
      description:
        'Adds one or more tasks to a list. To plan a piece of work, break it into tasks that ' +
        'one person could finish and create them all in one call.',
      input: z.object({
        project: projectName,
        list: optionalText.describe('Defaults to the first list in the project.'),
        tasks: z
          .array(
            z.object({
              title: text,
              description: optionalText,
              assignees: memberNames.describe('Full names of members.'),
              due: optionalText.describe(`${DATE_HELP} A date alone means the end of that day.`),
            }),
          )
          .min(1),
      }),
      effect: 'add',
      async run(input) {
        const board = await openProject(backend, input.project);
        const list = input.list ? find('list', board.lists, input.list) : board.lists[0];
        if (!list) throw new UserError(`"${board.project.name}" has no lists. Create one first.`);

        // Check everything before creating anything, so that a typo in the last
        // task doesn't leave the others behind.
        const newTasks = input.tasks.map(
          (task): NewTask => ({
            listId: list.id,
            title: task.title,
            description: task.description,
            assigneeIds: findMembers(board, task.assignees),
            due: task.due && parseDate(task.due, view.timeZone, 'end'),
          }),
        );

        const created: Task[] = [];
        try {
          for (const task of newTasks) created.push(await backend.createTask(task));
        } catch (error) {
          if (created.length === 0) throw error;
          throw new UserError(
            `Only the first ${created.length} of ${newTasks.length} tasks were created, so ` +
              `don't create those again. Then this went wrong: ${(error as Error).message}`,
          );
        }
        return {
          project: board.project.name,
          created: created.map((task) => showTask(task, board, view)),
        };
      },
    }),

    defineTool({
      name: 'update_task',
      title: 'Update task',
      description:
        'Changes one task: edit it, move it to another list, assign people, set the due date, ' +
        'complete it or archive it. Only the fields given are changed.',
      input: z.object({
        project: projectName,
        task: text.describe('The task ID, or its exact title.'),
        title: optionalText,
        description: optionalText.describe('Replaces the whole description.'),
        list: optionalText.describe('The list to move it to.'),
        assign: memberNames.describe('Full names of members to add.'),
        unassign: memberNames.describe('Full names of members to remove.'),
        due: optionalText.describe(
          `${DATE_HELP} A date alone means the end of that day. "none" removes the due date.`,
        ),
        completed: z
          .boolean()
          .optional()
          .describe('True for a finished task, also when you move it to a list such as Done.'),
        archived: z
          .boolean()
          .optional()
          .describe('True takes the task off the board. False puts an archived task back.'),
      }),
      effect: 'change',
      async run({ title, description, list, assign, unassign, due, completed, ...input }) {
        const board = await openProject(backend, input.project);
        const { item: task, restoring } = await findToChange(
          'task',
          input.task,
          input.archived,
          (options) => backend.listTasks(board.project.id, options),
        );
        if (restoring && !list && !board.lists.some(({ id }) => id === task.listId)) {
          throw new UserError(
            `The list that "${task.title}" was in is archived too. Choose another list for it.`,
          );
        }

        const removed = findMembers(board, unassign);
        const assignees = new Set([...task.assigneeIds, ...findMembers(board, assign)]);

        const updated = await backend.updateTask(task.id, {
          title,
          description,
          completed,
          archived: input.archived,
          listId: list && find('list', board.lists, list).id,
          assigneeIds: (assign || unassign) && [...assignees].filter((id) => !removed.includes(id)),
          due: due?.toLowerCase() === 'none' ? null : due && parseDate(due, view.timeZone, 'end'),
        });
        return {
          project: board.project.name,
          [input.archived ? 'archived' : 'updated']: showTask(updated, board, view),
        };
      },
    }),
  ];
}
